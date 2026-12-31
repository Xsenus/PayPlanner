using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private sealed record CourtTaskFixture(PaymentContext Db, User User, ClientCase Case, DateTime HearingAt)
    {
        internal CasesV2Controller Controller => CreateController(Db, User);

        internal Task<bool> Sync() => ClientCaseDeadlineTaskSyncService.SyncAsync(Db, Case.Id, User.Id, User.FullName, default);

        internal TaskJournalItem Manual(DateTime dueAt, bool bound = true)
            => new()
            {
                ClientCaseId = bound ? Case.Id : null,
                ClientId = Case.ClientId,
                LegalEntityId = Case.LegalEntityId,
                AuthorUserId = User.Id,
                AssigneeUserId = User.Id,
                ObjectName = "Ручной объект",
                Title = "Встреча в суде",
                Description = "Сохранить описание",
                Type = "courtHearing",
                Status = "inProgress",
                TagsJson = "[\"manual\"]",
                RemindersJson = "[\"atDue\"]",
                DueAt = dueAt,
                Priority = "high",
            };

        internal async Task<HearingTaskReview> Review()
            => CourtTaskOk(await Controller.GetHearingTasks(Case.Id, default));

        internal async Task<HearingTaskReview> Apply(HearingTaskDecision decision)
            => CourtTaskOk(await Controller.ApplyHearingTask(Case.Id, decision, default));
    }

    private static T CourtTaskOk<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private static async Task<CourtTaskFixture> SeedCourtTaskRules(PaymentContext db, bool legal = false)
    {
        var actor = await CreateUserAsync(db, "hearing-rules@example.test", "Юрист");
        await GrantSectionPermissionAsync(db, actor, RolePermissionCatalog.Tasks, viewScope: DataVisibilityScope.Own);
        var start = DateTime.UtcNow.Date.AddDays(30).AddHours(10);
        var clientCase = new ClientCase
        {
            Title = "Дело о взыскании",
            Status = ClientCaseStatus.Open,
            ResponsibleUserId = actor.Id,
            Client = legal ? null : new Client { Name = "Клиент", ResponsibleUserId = actor.Id, IsActive = true },
            LegalEntity = legal ? new LegalEntity { ShortName = "Компания", ResponsibleUserId = actor.Id } : null,
            NextHearingAt = start,
        };
        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();
        return new CourtTaskFixture(db, actor, clientCase, start);
    }

    [Theory]
    [InlineData(false, "ИВАНОВА А.С.")]
    [InlineData(true, "ООО «СУД И ПРАВО»")]
    public async Task HearingTitles_RespectNumbersManualEditsAndOldSettings(bool legal, string label)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db, legal);
        if (legal) fixture.Case.LegalEntity!.ShortName = "ООО «Суд и право»";
        else fixture.Case.Client!.Name = "Иванова  Анна Сергеевна";
        fixture.Case.CourtCaseNumber = "2-123/2026";
        var policy = new SystemSetting
        {
            Key = CourtTaskSettings.Key,
            Value = new CourtTaskSettings().Serialize().Replace("\"compactHearingTitles\":true,", "", StringComparison.Ordinal),
        };
        Assert.DoesNotContain("compactHearingTitles", policy.Value);
        db.SystemSettings.Add(policy);
        await db.SaveChangesAsync();
        await fixture.Sync();
        var attendance = await db.TaskJournalItems.SingleAsync(task => task.DueAt == fixture.HearingAt);
        var preparation = await db.TaskJournalItems.SingleAsync(task => task.DueAt != fixture.HearingAt);
        Assert.Equal($"{label} - С/З ДЕЛО №2-123/2026", attendance.Title);
        Assert.Equal($"{label} - ПОДГ. К С/З ДЕЛО №2-123/2026", preparation.Title);
        attendance.Title = "Взять подлинники и доверенность";
        fixture.Case.CourtCaseNumber = "№ 2-456/2026";
        await db.SaveChangesAsync();
        await fixture.Sync();
        Assert.Equal($"{label} - ПОДГ. К С/З ДЕЛО №2-456/2026", preparation.Title);
        policy.Value = new CourtTaskSettings { CompactHearingTitles = false }.Serialize();
        await db.SaveChangesAsync();
        await fixture.Sync();
        await fixture.Sync();
        Assert.Equal("Подготовиться к заседанию", preparation.Title);
        Assert.Equal("Взять подлинники и доверенность", attendance.Title);
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
    }

    [Theory]
    [InlineData(true, 2)]
    [InlineData(false, 2)]
    [InlineData(true, 0)]
    [InlineData(false, 0)]
    public async Task HearingTitles_LegacyCalendarDateSurvivesTimePrecisionChange(bool oldAllDay, int shiftDays)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        fixture.Case.NextHearingAt = null;
        var day = fixture.HearingAt.Date;
        var hearing = new ClientCaseCourtEvent
        {
            Title = "Слушание",
            SourceUrl = "https://test--sam.sudrf.ru/card",
            ScheduledAt = oldAllDay ? day : day.AddHours(9),
            AllDay = oldAllDay,
        };
        fixture.Case.CourtEvents.Add(hearing);
        await db.SaveChangesAsync();
        await fixture.Sync();
        var preparation = await db.TaskJournalItems.SingleAsync(task => task.DueAt < day);
        var oldDue = preparation.DueAt;
        var comments = await db.TaskJournalComments.Where(row => row.TaskJournalItemId == preparation.Id
            && row.Kind == "system" && row.MetadataJson.Contains("hearingSource")).ToListAsync();
        Assert.NotEmpty(comments);
        foreach (var comment in comments) comment.MetadataJson = "{}";
        preparation.Title = "Подготовиться к заседанию";
        var oldTime = oldAllDay ? "" : " 13:00 по местному времени суда";
        preparation.Description = $"Заседание назначено на {day:dd.MM.yyyy}{oldTime}.\nКонтроль: {preparation.Title}.";
        hearing.AllDay = !oldAllDay;
        hearing.ScheduledAt = day.AddDays(shiftDays).AddHours(hearing.AllDay ? 0 : 9);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = CourtTaskSettings.Key,
            Value = new CourtTaskSettings { PreparationDays = 5 }.Serialize(),
        });
        await db.SaveChangesAsync();
        await fixture.Sync();
        if (shiftDays == 2) Assert.Equal(oldDue, preparation.DueAt);
        Assert.Equal(shiftDays != 0, preparation.Title.Contains("(ПЕРЕНОС)", StringComparison.Ordinal));
        Assert.False(await fixture.Sync());
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
    }

    [Theory]
    [InlineData(0, false, false)]
    [InlineData(2, true, false)]
    [InlineData(0, false, true)]
    [InlineData(2, true, true)]
    public async Task HearingTitles_CompareHearingInsteadOfPreparationDeadline(int shiftDays, bool moved, bool legacy)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        await fixture.Sync();
        var preparation = await db.TaskJournalItems.SingleAsync(task => task.DueAt != fixture.HearingAt);
        if (legacy)
        {
            var comments = await db.TaskJournalComments.Where(row => row.TaskJournalItemId == preparation.Id
                && row.Kind == "system" && row.MetadataJson.Contains("hearingSource")).ToListAsync();
            Assert.NotEmpty(comments);
            foreach (var comment in comments) comment.MetadataJson = "{}";
            preparation.Title = "Подготовиться к заседанию";
            preparation.Description = $"Заседание назначено на {fixture.HearingAt:dd.MM.yyyy HH:mm} UTC.\nКонтроль: {preparation.Title}.";
        }
        fixture.Case.NextHearingAt = fixture.HearingAt.AddDays(shiftDays);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = CourtTaskSettings.Key,
            Value = new CourtTaskSettings { PreparationDays = 5 }.Serialize(),
        });
        await db.SaveChangesAsync();
        await fixture.Sync();
        Assert.Equal(fixture.HearingAt.AddDays(shiftDays - 5), preparation.DueAt);
        Assert.Equal(moved, preparation.Title.Contains("(ПЕРЕНОС)", StringComparison.Ordinal));
        Assert.False(await fixture.Sync());
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
    }

    [Fact]
    public async Task HearingTitles_PreserveManualLegacyPhraseWithDifferentControlCaption()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        await fixture.Sync();
        var preparation = await db.TaskJournalItems.SingleAsync(task => task.DueAt != fixture.HearingAt);
        preparation.Title = "Подготовиться к заседанию";
        fixture.Case.CourtCaseNumber = "2-55/2026";
        var policy = new SystemSetting { Key = CourtTaskSettings.Key, Value = new CourtTaskSettings { CompactHearingTitles = false }.Serialize() };
        db.SystemSettings.Add(policy);
        await db.SaveChangesAsync();
        await fixture.Sync();
        Assert.Equal("Подготовиться к заседанию", preparation.Title);
        policy.Value = new CourtTaskSettings { CompactHearingTitles = true }.Serialize();
        await db.SaveChangesAsync();
        await fixture.Sync();
        Assert.Equal("Подготовиться к заседанию", preparation.Title);
        Assert.False(await fixture.Sync());
    }

    public class HearingAssignmentNotifications : DispatchProxy
    {
        public PaymentContext Db { get; set; } = null!;
        public List<(string Method, int? Previous, string? Name, int? Current)> Calls { get; } = [];

        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            Assert.Null(Db.Database.CurrentTransaction);
            var task = Assert.IsType<TaskJournalItem>(args![0]);
            Assert.Equal(task.AssigneeUserId, Db.TaskJournalItems.AsNoTracking().Single(t => t.Id == task.Id).AssigneeUserId);
            var assigned = method!.Name == nameof(INotificationService.NotifyTaskAssignedAsync);
            Calls.Add((method.Name, assigned ? null : (int?)args[1], assigned ? null : (string?)args[2], task.AssigneeUserId));
            return Task.FromResult<IReadOnlyList<NotificationDelivery>>([]);
        }
    }

    [Fact]
    public async Task CourtTaskRules_AllowOneTimeAssignmentWithoutSavingWhenTaskEditIsDenied()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var employee = await CreateUserAsync(db, "one-hearing@example.test", "Представитель");
        await GrantSectionPermissionAsync(db, fixture.User, RolePermissionCatalog.Tasks, canEdit: false, viewScope: DataVisibilityScope.Own);
        var review = await fixture.Review();
        Assert.True(review.CanAssignOnCreate);
        Assert.False(review.CanSetDefault);
        var row = Assert.Single(review.Items, item => item.Kind == "attendance");
        var assign = new HearingTaskDecision(row.Key, row.HearingAt, row.DueAt, AssigneeUserId: employee.Id);
        Assert.IsType<ForbidResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, assign with { RememberAssignee = true }, default)).Result);
        Assert.Empty(await db.TaskJournalItems.ToListAsync());
        await fixture.Apply(assign);
        Assert.Equal(employee.Id, (await db.TaskJournalItems.SingleAsync()).AssigneeUserId);
    }

    [Fact]
    public async Task CourtTaskRules_RememberedAssigneeIsUsedForNewTasksWithoutReassigningSiblingsOrCreatingDuplicates()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var employee = await CreateUserAsync(db, "advocate@example.test", "Представитель");
        await fixture.Sync();
        var review = await fixture.Review();
        Assert.True(review.CanSetDefault);
        var row = Assert.Single(review.Items, item => item.Kind == "attendance");
        Assert.NotNull(row.AssignmentVersion);
        var assign = new HearingTaskDecision(row.Key, row.HearingAt, row.DueAt, row.TaskId, row.AssignmentVersion, employee.Id, true);
        var thread = new InternalChatThread { Kind = InternalChatThreadKinds.Task, TaskJournalItemId = row.TaskId };
        thread.Members.Add(new InternalChatMember { UserId = fixture.User.Id, Role = "owner" });
        db.InternalChatThreads.Add(thread);
        await db.SaveChangesAsync();
        var service = DispatchProxy.Create<INotificationService, HearingAssignmentNotifications>();
        var recorder = (HearingAssignmentNotifications)service;
        recorder.Db = db;
        var controller = CreateController(db, fixture.User, notificationService: service);
        var updated = CourtTaskOk(await controller.ApplyHearingTask(fixture.Case.Id, assign, default));
        Assert.Equal(employee.Id, updated.DefaultAssigneeId);
        Assert.Equal(employee.FullName, updated.DefaultAssigneeName);
        Assert.IsType<ConflictObjectResult>((await controller.ApplyHearingTask(fixture.Case.Id, assign, default)).Result);
        var notice = Assert.Single(recorder.Calls);
        Assert.Equal(nameof(INotificationService.NotifyTaskReassignedAsync), notice.Method);
        Assert.Equal(fixture.User.Id, notice.Previous);
        Assert.Equal(row.AssigneeName, notice.Name);
        Assert.Equal(employee.Id, notice.Current);
        var members = await db.InternalChatThreads.AsNoTracking().Where(t => t.Id == thread.Id)
            .SelectMany(t => t.Members).Where(m => m.IsActive).ToListAsync();
        Assert.Equal("member", Assert.Single(members, m => m.UserId == employee.Id).Role);
        Assert.Equal("owner", Assert.Single(members, m => m.UserId == fixture.User.Id).Role);
        await fixture.Sync();
        var tasks = await db.TaskJournalItems.AsNoTracking().Include(t => t.Participants).ToListAsync();
        Assert.Equal(2, tasks.Count);
        var assigned = Assert.Single(tasks, task => task.Id == row.TaskId);
        Assert.Equal(employee.Id, assigned.AssigneeUserId);
        Assert.Equal(employee.Id, Assert.Single(assigned.Participants, p => p.Role == "assignee").UserId);
        Assert.Equal(fixture.User.Id, Assert.Single(tasks, t => t.Id != assigned.Id).AssigneeUserId);
        Assert.Equal(fixture.User.Id, fixture.Case.ResponsibleUserId);
        var reset = new HearingTaskDecision("case-assignee", default, default, RememberAssignee: true, ExpectedDefaultId: employee.Id);
        Assert.Null((await fixture.Apply(reset)).DefaultAssigneeId);
        await fixture.Sync();
        Assert.Equal(employee.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == assigned.Id)).AssigneeUserId);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CourtTaskRules_AssigneePreferenceChecksEmployeeAndRespectsCaseEditAccess(bool active)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db, true);
        var employee = await CreateUserAsync(db, "case-staff@example.test", "Представитель");
        employee.IsActive = active;
        await db.SaveChangesAsync();
        var choose = new HearingTaskDecision("case-assignee", default, default, AssigneeUserId: employee.Id, RememberAssignee: true);
        if (active) Assert.Equal(employee.Id, (await fixture.Apply(choose)).DefaultAssigneeId);
        else Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, choose, default)).Result);
        await fixture.Sync();
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
        Assert.All(await db.TaskJournalItems.ToListAsync(), task => Assert.Equal(active ? employee.Id : fixture.User.Id, task.AssigneeUserId));
        await GrantSectionPermissionAsync(db, fixture.User, RolePermissionCatalog.Cases, canEdit: false);
        Assert.IsType<ForbidResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, choose, default)).Result);
    }

    [Fact]
    public async Task CourtTaskRules_SettingsRequireLiveAdminValidateAllIntervalsAndRejectStaleSave()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var impostor = CreateController(db, fixture.User, includeAdminRoleClaim: true);
        Assert.IsType<ForbidResult>((await impostor.GetCourtTaskSettings(default)).Result);
        Assert.IsType<ForbidResult>((await impostor.UpdateCourtTaskSettings(new(), default)).Result);
        var admin = await CreateUserAsync(db, "hearing-admin@example.test", "Администратор");
        admin.Role!.Name = "admin";
        await db.SaveChangesAsync();
        var controller = CreateController(db, admin);
        var initial = CourtTaskOk(await controller.GetCourtTaskSettings(default));
        Assert.Equal(new CourtTaskSettings(), initial);
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<CourtTaskSettings>("{}"));
        foreach (var invalid in new[]
        {
            initial with { PreparationDays = 0 }, initial with { AppealFollowupDays = 91 },
            initial with { WritObtainDays = -1 }, initial with { WritSubmitDays = 100 },
        })
            Assert.IsType<BadRequestObjectResult>((await controller.UpdateCourtTaskSettings(invalid, default)).Result);

        var edit = initial with
        {
            PreparationEnabled = false,
            AttendanceEnabled = false,
            PreparationDays = 1,
            AppealFollowupDays = 90,
            ShowHearingWizard = false,
            SuggestHigherCourt = false,
            SyncLinkedInstances = true,
        };
        var saved = CourtTaskOk(await controller.UpdateCourtTaskSettings(edit, default));
        Assert.NotEmpty(saved.Version);
        Assert.Equal(edit with { Version = saved.Version }, saved);
        Assert.IsType<ConflictObjectResult>((await controller.UpdateCourtTaskSettings(initial, default)).Result);
        Assert.Equal(saved, await CourtTaskSettings.LoadAsync(db, default));
        Assert.False(await fixture.Sync());
        var review = await fixture.Review();
        Assert.False(review.ShowHearingWizard);
        Assert.False(review.SuggestHigherCourt);
        Assert.Equal(fixture.HearingAt.AddDays(-1), Assert.Single(review.Items, row => row.Kind == "preparation").DueAt);
        Assert.All(review.Items, row => Assert.True(row.CanCreate));
        admin.IsApproved = false;
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await controller.UpdateCourtTaskSettings(saved, default)).Result);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    public async Task CourtTaskRules_ManualExactMatchNeverAdoptedUntilLinkedAndNotChangedOnMove(bool legal, bool bound)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db, legal);
        var manual = fixture.Manual(fixture.HearingAt, bound);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
        Assert.Equal(bound ? fixture.Case.Id : (int?)null, manual.ClientCaseId);
        Assert.Equal("[\"manual\"]", manual.TagsJson);
        Assert.Empty(manual.Comments);
        var review = await fixture.Review();
        var slot = Assert.Single(review.Items, row => row.Kind == "attendance");
        Assert.Equal(bound ? "existing" : "missing", slot.Status);
        Assert.Equal(!bound, slot.CanCreate);
        var candidate = Assert.Single(slot.Candidates);
        Assert.Equal(manual.Id, candidate.Id);
        var decision = new HearingTaskDecision(slot.Key, slot.HearingAt, slot.DueAt, manual.Id, candidate.Version);
        var linked = Assert.Single((await fixture.Apply(decision)).Items, row => row.Kind == "attendance");
        Assert.Equal(manual.Id, linked.TaskId);
        Assert.Empty(linked.Candidates);
        Assert.False(linked.CanCreate);
        await fixture.Apply(decision);
        Assert.False(await fixture.Sync());
        Assert.Equal(fixture.Case.Id, manual.ClientCaseId);
        Assert.Single(await db.TaskJournalComments.Where(row => row.TaskJournalItemId == manual.Id).ToArrayAsync());
        Assert.Contains("manual", manual.TagsJson, StringComparison.Ordinal);
        Assert.Contains($"case-deadline:{slot.Key}", manual.TagsJson, StringComparison.Ordinal);
        fixture.Case.NextHearingAt = fixture.HearingAt.AddDays(7);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.Single(await db.TaskJournalItems.Where(row => row.DueAt == fixture.HearingAt.AddDays(7)).ToArrayAsync());
        fixture.Case.NextHearingAt = null;
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        await db.Entry(manual).ReloadAsync();
        Assert.Equal(fixture.HearingAt, manual.DueAt);
        Assert.Equal("inProgress", manual.Status);
        Assert.Equal("Встреча в суде", manual.Title);
        Assert.Equal("Сохранить описание", manual.Description);
        Assert.Equal(fixture.User.Id, manual.AssigneeUserId);
        Assert.Equal("[\"atDue\"]", manual.RemindersJson);
        Assert.Equal(TaskClientBillingClassification.Legacy, manual.ClientBillingClassification);
    }

    [Fact]
    public async Task CourtTaskRules_SharedTimesDoNotMergeDistinctHearingsOrConfuseTheTwoRoles()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var start = fixture.HearingAt;
        fixture.Case.CourtEvents.Add(new() { Title = "А", CourtInstance = "first", CourtCaseNumber = "А-1", ScheduledAt = start });
        fixture.Case.CourtEvents.Add(new() { Title = "Б", CourtInstance = "appeal", CourtCaseNumber = "Б-2", ScheduledAt = start });
        fixture.Case.CourtEvents.Add(new() { Title = "В", ScheduledAt = start.AddDays(3) });
        var manual = fixture.Manual(start);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        var review = await fixture.Review();
        Assert.Equal(6, review.Items.Count);
        Assert.Equal(6, review.Items.Select(item => item.TaskId).Distinct().Count());
        Assert.Equal("attendance", Assert.Single(review.Items, row => row.TaskId == manual.Id).Kind);
        Assert.Equal(3, await db.TaskJournalItems.CountAsync(item => item.DueAt == start));
        Assert.Equal(2, review.Items.Count(item => item.SourceTitle == "Б" && item.CourtCaseNumber == "Б-2"));
        Assert.All(review.Items, row => Assert.Equal("existing", row.Status));
        Assert.Equal("[\"manual\"]", manual.TagsJson);
    }

    [Theory]
    [InlineData("done")]
    [InlineData("cancelled")]
    public async Task CourtTaskRules_ClosedTasksStayClosedAndManualLabelsDoNotAuthorizeCancellation(string status)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var manual = fixture.Manual(fixture.HearingAt);
        manual.Status = status;
        var spoof = fixture.Manual(fixture.HearingAt.AddHours(2));
        spoof.TagsJson = "[\"case-deadline\",\"case-deadline:attendance-hearing\",\"судебное-заседание\"]";
        db.TaskJournalItems.AddRange(manual, spoof);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var prep = await db.TaskJournalItems.SingleAsync(task => task.DueAt == fixture.HearingAt.AddDays(-3));
        prep.Status = status;
        db.SystemSettings.Add(new SystemSetting
        {
            Key = CourtTaskSettings.Key,
            Value = new CourtTaskSettings { PreparationDays = 5 }.Serialize(),
        });
        await db.SaveChangesAsync();
        Assert.False(await fixture.Sync());
        Assert.All((await fixture.Review()).Items, row =>
        {
            Assert.Equal(status, row.Status);
            Assert.False(row.CanCreate);
            Assert.Empty(row.Candidates);
        });
        fixture.Case.NextHearingAt = null;
        await db.SaveChangesAsync();
        Assert.False(await fixture.Sync());
        Assert.Equal(3, await db.TaskJournalItems.CountAsync());
        Assert.Equal("inProgress", spoof.Status);
        Assert.Equal(fixture.HearingAt.AddHours(2), spoof.DueAt);
        Assert.Empty(spoof.Comments);
    }

    [Fact]
    public async Task CourtTaskRules_WizardCreatesOnlyOneSelectedRoleAndRejectsStaleOrUnavailableSources()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var hearing = new ClientCaseCourtEvent { Title = "Слушание", ScheduledAt = fixture.HearingAt.Date, AllDay = true };
        fixture.Case.CourtEvents.Add(hearing);
        fixture.Case.CourtEvents.Add(new() { Title = "Завершено", ScheduledAt = fixture.HearingAt, HearingOutcome = "considered" });
        fixture.Case.CourtEvents.Add(new() { Title = "Архив", ScheduledAt = fixture.HearingAt, MovementStatus = "archived" });
        fixture.Case.CourtEvents.Add(new() { Title = "Ранее", ScheduledAt = DateTime.UtcNow.AddDays(-1) });
        await db.SaveChangesAsync();
        var review = await fixture.Review();
        Assert.Equal(2, review.Items.Count);
        var slot = Assert.Single(review.Items, row => row.Kind == "attendance");
        Assert.Equal(DateTimeKind.Utc, slot.HearingAt.Kind);
        Assert.Equal(fixture.HearingAt.Date.AddHours(9), slot.DueAt);
        Assert.True(slot.AllDay);
        var decision = new HearingTaskDecision(slot.Key, slot.HearingAt, slot.DueAt);
        var created = await fixture.Apply(decision);
        Assert.Equal(fixture.Case.Id, created.CaseId);
        Assert.True(Assert.Single(created.Items, row => row.Kind == "preparation").CanCreate);
        var task = Assert.Single(await db.TaskJournalItems.ToListAsync());
        Assert.Equal(slot.DueAt, task.DueAt);
        Assert.Equal($"КЛИЕНТ - С/З ДЕЛО CRM №{fixture.Case.Id}", task.Title);
        var historyCount = await db.TaskJournalComments.CountAsync();
        await fixture.Apply(decision);
        Assert.Equal(historyCount, await db.TaskJournalComments.CountAsync());
        hearing.ScheduledAt = fixture.HearingAt.Date.AddDays(1);
        await db.SaveChangesAsync();
        var stale = await fixture.Controller.ApplyHearingTask(fixture.Case.Id, decision, default);
        Assert.IsType<ConflictObjectResult>(stale.Result);
        fixture.Case.Status = ClientCaseStatus.Closed;
        await db.SaveChangesAsync();
        Assert.Empty((await fixture.Review()).Items);
        Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, decision, default)).Result);
        Assert.Single(await db.TaskJournalItems.ToListAsync());
    }

    [Theory]
    [InlineData("title")]
    [InlineData("number")]
    [InlineData("instance")]
    [InlineData("participant")]
    public async Task CourtTaskRules_LinkVersionRequiresCurrentSourceAndParticipants(string change)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var hearing = new ClientCaseCourtEvent { Title = "Слушание", ScheduledAt = fixture.HearingAt };
        fixture.Case.CourtEvents.Add(hearing);
        var manual = fixture.Manual(fixture.HearingAt, false);
        var other = await CreateUserAsync(db, "observer@example.test", "Наблюдатель");
        manual.Participants.Add(new() { UserId = fixture.User.Id, DisplayName = fixture.User.FullName });
        var observer = new TaskJournalParticipant { UserId = other.Id, Role = "observer", DisplayName = other.FullName };
        manual.Participants.Add(observer);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();

        var row = Assert.Single((await fixture.Review()).Items, item => item.Kind == "attendance");
        var initial = Assert.Single(row.Candidates);
        Assert.Equal(64, initial.Version.Length);
        var choice = new HearingTaskDecision(row.Key, row.HearingAt, row.DueAt, initial.Id, initial.Version);
        switch (change)
        {
            case "title": hearing.Title = "Заседание по другому требованию"; break;
            case "number": hearing.CourtCaseNumber = "2-405/2026"; break;
            case "instance": hearing.CourtInstance = "appeal"; break;
            case "participant": observer.IsObserverSubscription = true; break;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, choice, default)).Result);
        var unchanged = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Null(unchanged.ClientCaseId);
        Assert.Equal("[\"manual\"]", unchanged.TagsJson);
        Assert.Empty(await db.TaskJournalComments.ToArrayAsync());

        var current = Assert.Single((await fixture.Review()).Items, item => item.Key == row.Key);
        Assert.Equal((row.HearingAt, row.DueAt), (current.HearingAt, current.DueAt));
        var refreshed = choice with { TaskVersion = Assert.Single(current.Candidates).Version };
        Assert.NotEqual(choice.TaskVersion, refreshed.TaskVersion);
        // Tracking fix-up can populate the collection in a different order than the read-only preview.
        await db.TaskJournalParticipants.OrderByDescending(p => p.Id).LoadAsync();
        await fixture.Apply(refreshed);
        db.ChangeTracker.Clear();
        await fixture.Apply(refreshed);
        Assert.Equal(fixture.Case.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).ClientCaseId);
        Assert.Single(await db.TaskJournalComments.ToArrayAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CourtTaskRules_LinkVersionCannotBeReusedForAnotherCaseOrSimultaneousHearing(bool sameCase)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var target = fixture;
        if (sameCase)
        {
            fixture.Case.CourtEvents.Add(new() { Title = "Заседание", ScheduledAt = fixture.HearingAt });
            fixture.Case.CourtEvents.Add(new() { Title = "Заседание", ScheduledAt = fixture.HearingAt });
        }
        else
        {
            var other = new ClientCase
            {
                ClientId = fixture.Case.ClientId,
                ResponsibleUserId = fixture.User.Id,
                Title = fixture.Case.Title,
                Status = ClientCaseStatus.Open,
                NextHearingAt = fixture.HearingAt,
            };
            db.ClientCases.Add(other);
            target = fixture with { Case = other };
        }
        var manual = fixture.Manual(fixture.HearingAt, false);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        var first = (await fixture.Review()).Items.First(item => item.Kind == "attendance");
        var second = Assert.Single((await target.Review()).Items,
            item => item.Kind == "attendance" && (!sameCase || item.Key != first.Key));
        Assert.Equal((first.HearingAt, first.DueAt), (second.HearingAt, second.DueAt));
        if (sameCase) Assert.NotEqual(first.Key, second.Key);
        else Assert.Equal(first.Key, second.Key);
        var version = Assert.Single(first.Candidates).Version;
        Assert.NotEqual(version, Assert.Single(second.Candidates).Version);
        var stale = new HearingTaskDecision(second.Key, second.HearingAt, second.DueAt, manual.Id, version);
        Assert.IsType<ConflictObjectResult>((await target.Controller.ApplyHearingTask(target.Case.Id, stale, default)).Result);
        Assert.Null((await db.TaskJournalItems.AsNoTracking().SingleAsync()).ClientCaseId);
        Assert.Empty(await db.TaskJournalComments.ToArrayAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CourtTaskRules_AssignmentVersionRejectsStaleHearingOrParticipantBeforeNotification(bool participant)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var employee = await CreateUserAsync(db, "new-employee@example.test", "Представитель");
        var hearing = new ClientCaseCourtEvent { Title = "Слушание", ScheduledAt = fixture.HearingAt };
        fixture.Case.CourtEvents.Add(hearing);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var row = Assert.Single((await fixture.Review()).Items, item => item.Kind == "attendance");
        Assert.NotNull(row.AssignmentVersion);
        var choice = new HearingTaskDecision(row.Key, row.HearingAt, row.DueAt, row.TaskId, row.AssignmentVersion, employee.Id, true);
        var service = DispatchProxy.Create<INotificationService, HearingAssignmentNotifications>();
        var recorder = (HearingAssignmentNotifications)service;
        recorder.Db = db;
        var controller = CreateController(db, fixture.User, notificationService: service);
        var expectedUserId = fixture.User.Id;
        if (participant)
        {
            var other = await CreateUserAsync(db, "replacement@example.test", "Другой сотрудник");
            expectedUserId = other.Id;
            var assignee = await db.TaskJournalParticipants.SingleAsync(p => p.TaskJournalItemId == row.TaskId && p.Role == "assignee");
            assignee.UserId = other.Id;
            assignee.DisplayName = other.FullName;
        }
        else hearing.CourtCaseNumber = "2-600/2026";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var history = await db.TaskJournalComments.CountAsync();
        Assert.IsType<ConflictObjectResult>((await controller.ApplyHearingTask(fixture.Case.Id, choice, default)).Result);
        Assert.Empty(recorder.Calls);
        Assert.Equal(history, await db.TaskJournalComments.CountAsync());
        Assert.Equal(fixture.User.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == row.TaskId)).AssigneeUserId);
        Assert.Equal(expectedUserId, (await db.TaskJournalParticipants.AsNoTracking()
            .SingleAsync(p => p.TaskJournalItemId == row.TaskId && p.Role == "assignee")).UserId);

        var review = await fixture.Review();
        Assert.Null(review.DefaultAssigneeId);
        var version = Assert.Single(review.Items, item => item.Key == row.Key).AssignmentVersion;
        Assert.NotNull(version);
        Assert.NotEqual(row.AssignmentVersion, version);
        var refreshed = choice with { TaskVersion = version };
        var result = CourtTaskOk(await controller.ApplyHearingTask(fixture.Case.Id, refreshed, default));
        Assert.Equal(employee.Id, result.DefaultAssigneeId);
        Assert.Equal(employee.Id, Assert.Single(recorder.Calls).Current);
        Assert.Equal(employee.Id, (await db.TaskJournalParticipants.AsNoTracking()
            .SingleAsync(p => p.TaskJournalItemId == row.TaskId && p.Role == "assignee")).UserId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CourtTaskRules_ReassignVersionProtectsDonorHearingAndGeneratedParticipants(bool participant)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        fixture.Case.CourtEvents.Add(new() { Title = "Первое", ScheduledAt = fixture.HearingAt });
        fixture.Case.CourtEvents.Add(new() { Title = "Второе", ScheduledAt = fixture.HearingAt });
        var manual = fixture.Manual(fixture.HearingAt);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var generated = await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.DueAt == fixture.HearingAt && t.Id != manual.Id);
        var review = await fixture.Review();
        var target = Assert.Single(review.Items, row => row.TaskId == generated.Id);
        var donor = Assert.Single(review.Items, row => row.TaskId == manual.Id);
        var choice = new HearingTaskDecision(target.Key, target.HearingAt, target.DueAt,
            manual.Id, Assert.Single(target.Candidates).Version);
        if (participant)
        {
            await db.TaskJournalParticipants.Where(p => p.TaskJournalItemId == generated.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(p => p.SortOrder, 2));
        }
        else
        {
            fixture.Case.CourtEvents.Single(item => item.Title == donor.SourceTitle).CourtCaseNumber = "2-702/2026";
            await db.SaveChangesAsync();
        }
        db.ChangeTracker.Clear();
        var history = await db.TaskJournalComments.CountAsync();
        Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, choice, default)).Result);
        Assert.Equal(history, await db.TaskJournalComments.CountAsync());
        Assert.Equal(generated.TagsJson, (await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == generated.Id)).TagsJson);
        Assert.Equal(manual.TagsJson, (await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == manual.Id)).TagsJson);
        var current = Assert.Single((await fixture.Review()).Items, row => row.Key == target.Key);
        var refreshed = choice with { TaskVersion = Assert.Single(current.Candidates).Version };
        Assert.NotEqual(choice.TaskVersion, refreshed.TaskVersion);
        var updated = await fixture.Apply(refreshed);
        Assert.Equal(manual.Id, Assert.Single(updated.Items, row => row.Key == target.Key).TaskId);
        Assert.Equal(generated.Id, Assert.Single(updated.Items, row => row.Key == donor.Key).TaskId);
    }

    [Fact]
    public async Task CourtTaskRules_LinkingRequiresVisibleEditableTaskSameOwnerTimeAndVersion()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var other = await CreateUserAsync(db, "other-hearing@example.test", "Коллега");
        var allowed = fixture.Manual(fixture.HearingAt, false);
        var hidden = fixture.Manual(fixture.HearingAt, false);
        hidden.AuthorUserId = hidden.AssigneeUserId = other.Id;
        hidden.Title = "Скрыто";
        var restricted = fixture.Manual(fixture.HearingAt, false);
        restricted.AuthorUserId = other.Id;
        var foreign = fixture.Manual(fixture.HearingAt, false);
        foreign.Client = new Client { Name = "Другой клиент", IsActive = true };
        foreign.ClientId = null;
        var foreignCase = fixture.Manual(fixture.HearingAt, false);
        foreignCase.ClientCase = new ClientCase { Title = "Другое дело", ClientId = fixture.Case.ClientId };
        var paid = fixture.Manual(fixture.HearingAt, false);
        paid.BillingModeSnapshot = "fixed";
        db.TaskJournalItems.AddRange(allowed, hidden, restricted, foreign, foreignCase, paid, fixture.Manual(fixture.HearingAt.AddMinutes(1), false));
        await db.SaveChangesAsync();
        var slot = Assert.Single((await fixture.Review()).Items, row => row.Kind == "attendance");
        var candidate = Assert.Single(slot.Candidates);
        Assert.Equal(allowed.Id, candidate.Id);
        var choice = new HearingTaskDecision(slot.Key, slot.HearingAt, slot.DueAt, allowed.Id, candidate.Version);
        foreach (var task in new[] { hidden, restricted, foreign, foreignCase, paid })
        {
            var denied = await fixture.Controller.ApplyHearingTask(fixture.Case.Id, choice with { TaskId = task.Id }, default);
            Assert.IsType<ConflictObjectResult>(denied.Result);
        }
        allowed.Title = "Изменено другим сотрудником";
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, choice, default)).Result);
        Assert.Null(allowed.ClientCaseId);
        Assert.Null(hidden.ClientCaseId);
        Assert.Empty(await db.TaskJournalComments.ToListAsync());
        var outsider = CreateController(db, other, includeAdminRoleClaim: true);
        Assert.IsType<NotFoundResult>((await outsider.GetHearingTasks(fixture.Case.Id, default)).Result);
        await GrantSectionPermissionAsync(db, fixture.User, RolePermissionCatalog.Tasks, canView: false);
        var noTasks = await fixture.Review();
        Assert.True(noTasks.SuggestHigherCourt);
        Assert.Empty(noTasks.Items);
        Assert.IsType<ForbidResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, choice, default)).Result);
    }

    [Fact]
    public async Task CourtTaskRules_IndependentCategoriesAndConfiguredIntervalsAlsoApplyToDetailedSources()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var date = fixture.HearingAt.Date;
        fixture.Case.DueDate = date;
        fixture.Case.MotionDeadlineAt = date;
        fixture.Case.CourtDecisionEffectiveAt = date;
        fixture.Case.ProceduralDeadlines.Add(new() { DeadlineType = "appeal", Title = "Апелляция", DueAt = date });
        fixture.Case.ProceduralDeadlines.Add(new() { DeadlineType = "hearing", Title = "Слушание", DueAt = date });
        fixture.Case.CourtComplaints.Add(new()
        {
            CourtInstance = new ClientCaseCourtInstance { ClientCase = fixture.Case, Instance = "appeal" },
            Title = "Жалоба",
            Status = "filed",
            FiledBy = "ours",
            FiledAt = date,
        });
        var settings = new CourtTaskSettings
        {
            AttendanceEnabled = false,
            PreparationDays = 6,
            WritObtainDays = 2,
            WritSubmitDays = 4,
            AppealFollowupDays = 11,
            OtherEnabled = false,
            DeadlinesEnabled = false,
            AppealsEnabled = false,
        };
        var policy = new SystemSetting { Key = CourtTaskSettings.Key, Value = settings.Serialize() };
        db.SystemSettings.Add(policy);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        var tasks = await db.TaskJournalItems.ToListAsync();
        Assert.Equal(2, tasks.Count);
        Assert.Equal(date.AddDays(-6).AddHours(9), Assert.Single(tasks, task => task.Type == "courtHearing").DueAt);
        Assert.Contains("через 2 дня", Assert.Single(tasks, task => task.Type == "control").Description);
        fixture.Case.ExecutiveWritReceivedAt = date.AddDays(2);
        policy.Value = (settings with { AppealsEnabled = true, WritsEnabled = false }).Serialize();
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var after = await db.TaskJournalItems.AsNoTracking().ToListAsync();
        Assert.Equal(4, after.Count);
        Assert.Contains(after, task => task.Status == "done" && task.TagsJson.Contains("writ-obtain"));
        Assert.Contains(after, task => task.DueAt == date.AddDays(11).AddHours(9) && task.Description!.Contains("через 11 дней"));
        policy.Value = (settings with { OtherEnabled = true, DeadlinesEnabled = true, AppealsEnabled = true }).Serialize();
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.Equal(7, await db.TaskJournalItems.CountAsync());
        Assert.Equal(date.AddDays(6).AddHours(9), (await db.TaskJournalItems.SingleAsync(task => task.TagsJson.Contains("writ-submit"))).DueAt);
    }

    [Fact]
    public async Task CourtTaskRules_LinkedInstanceKeepsPrimaryHearingAndUnrelatedDeadlines()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        fixture.Case.CourtUrl = "https://first.sudrf.ru/card";
        fixture.Case.CourtName = "Районный суд";
        fixture.Case.MotionDeadlineAt = fixture.HearingAt;
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var original = await db.TaskJournalItems.AsNoTracking().OrderBy(item => item.Id).ToArrayAsync();
        Assert.Equal(3, original.Length);
        var appeal = new ClientCaseCourtEvent
        {
            SourceType = "sudrf",
            SourceUrl = "https://appeal.sudrf.ru/card",
            Title = "Апелляция",
            CourtInstance = "appeal",
            ScheduledAt = fixture.HearingAt.AddDays(7),
            CourtName = "Областной суд",
        };
        fixture.Case.CourtEvents.Add(appeal);
        fixture.Case.MotionDeadlineAt = fixture.HearingAt.AddMonths(2);
        fixture.Case.ClaimFiledAt = fixture.HearingAt;
        await db.SaveChangesAsync();
        Task<bool> SyncAppeal() => ClientCaseDeadlineTaskSyncService.SyncInstanceHearingsAsync(
            db, fixture.Case.Id, "appeal", appeal.SourceUrl, fixture.User.Id, fixture.User.FullName, default);
        Assert.True(await SyncAppeal());
        Assert.False(await SyncAppeal());
        var updated = await db.TaskJournalItems.AsNoTracking().OrderBy(item => item.Id).ToArrayAsync();
        Assert.Equal(5, updated.Length);
        foreach (var task in original)
        {
            var same = Assert.Single(updated, item => item.Id == task.Id);
            Assert.Equal((task.Title, task.DueAt, task.Status, task.UpdatedAt), (same.Title, same.DueAt, same.Status, same.UpdatedAt));
        }
        Assert.All(updated.Skip(3), task => Assert.Contains("Суд: Областной суд", task.Description));
        Assert.Equal(4, (await fixture.Review()).Items.Count);
        Assert.True(await fixture.Sync());
        Assert.Equal(4, await db.TaskJournalItems.CountAsync(task => task.Type == "courtHearing" && task.Status == "new"));
        Assert.Equal(2, await db.TaskJournalItems.CountAsync(task => task.Type == "control" && task.Status == "new"));
    }

    [Fact]
    public async Task CourtTaskRules_MoveRetiresOnlySupersededAutomationWhenManualAlreadyCoversNewTime()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        Assert.True(await fixture.Sync());
        var first = await db.TaskJournalItems.SingleAsync(task => task.DueAt == fixture.HearingAt);
        var moved = fixture.HearingAt.AddDays(4);
        var manual = fixture.Manual(moved);
        db.TaskJournalItems.Add(manual);
        fixture.Case.NextHearingAt = moved;
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        Assert.Equal("cancelled", first.Status);
        Assert.Equal("inProgress", manual.Status);
        Assert.Empty(manual.Comments);
        Assert.Equal(1, await db.TaskJournalItems.CountAsync(task => task.DueAt == moved));
        Assert.Equal(1, await db.TaskJournalItems.CountAsync(task => task.DueAt == moved.AddDays(-3)));
        Assert.Equal(manual.Id, Assert.Single((await fixture.Review()).Items, row => row.Kind == "attendance").TaskId);
    }

    [Theory]
    [InlineData(true, true, "attendance")]
    [InlineData(true, false, "attendance")]
    [InlineData(false, true, "attendance")]
    [InlineData(false, false, "attendance")]
    [InlineData(true, true, "preparation")]
    [InlineData(true, false, "preparation")]
    public async Task CourtTaskRules_SimultaneousHearingsHonorExplicitCrossLinksAndReplay(
        bool bound, bool reverse, string kind)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var time = fixture.HearingAt;
        var due = kind == "attendance" ? time : time.AddDays(-3);
        var firstEvent = new ClientCaseCourtEvent { Title = "Первое", ScheduledAt = time };
        var secondEvent = new ClientCaseCourtEvent { Title = "Второе", ScheduledAt = time };
        fixture.Case.CourtEvents.Add(firstEvent);
        fixture.Case.CourtEvents.Add(secondEvent);
        var m1 = fixture.Manual(due, bound);
        var m2 = fixture.Manual(due, bound);
        var foreign = fixture.Manual(due, false);
        foreign.ClientId = null;
        foreign.Client = new Client { Name = "Другой клиент", IsActive = true };
        db.TaskJournalItems.AddRange(m1, m2, foreign);
        await db.SaveChangesAsync();

        async Task<string> Snapshot(int id) => JsonSerializer.Serialize(new
        {
            Task = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == id),
            History = await db.TaskJournalComments.AsNoTracking()
                .Where(comment => comment.TaskJournalItemId == id).OrderBy(comment => comment.Id).ToArrayAsync(),
        });

        var foreignBefore = await Snapshot(foreign.Id);
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        var review = await fixture.Review();
        Assert.Equal(4, review.Items.Count);
        var first = Assert.Single(review.Items, row => row.SourceTitle == firstEvent.Title && row.Kind == kind);
        var second = Assert.Single(review.Items, row => row.SourceTitle == secondEvent.Title && row.Kind == kind);
        Assert.NotEqual(first.Key, second.Key);
        Assert.Equal(first.HearingAt, second.HearingAt);
        Assert.Equal(first.DueAt, second.DueAt);
        foreach (var row in new[] { first, second })
            Assert.Equal(new[] { m1.Id, m2.Id }.Order(), row.Candidates.Select(item => item.Id).Order());

        static HearingTaskDecision Choose(HearingTaskRow row, int taskId)
            => new(row.Key, row.HearingAt, row.DueAt, taskId, row.Candidates.Single(item => item.Id == taskId).Version);

        var choices = new[] { Choose(second, m1.Id), Choose(first, m2.Id) };
        if (reverse) Array.Reverse(choices);
        var initial = choices[0];
        var remaining = choices[1];
        var selectedId = initial.TaskId!.Value;
        var otherId = remaining.TaskId!.Value;
        var otherBefore = await Snapshot(otherId);
        await fixture.Apply(initial);
        db.ChangeTracker.Clear(); // Lost response, retry with the original task version.
        var afterFirst = await Snapshot(selectedId);
        var retried = await fixture.Apply(initial);
        Assert.Equal(selectedId, retried.Items.Single(row => row.Key == initial.Key).TaskId);
        var open = retried.Items.Single(row => row.Key == remaining.Key);
        Assert.Equal(otherId, Assert.Single(open.Candidates).Id);
        Assert.Equal(otherBefore, await Snapshot(otherId));
        Assert.Equal(afterFirst, await Snapshot(selectedId));
        var otherRole = retried.Items.First(row => row.Kind != kind);
        foreach (var target in new[] { open, otherRole })
        {
            var invalid = initial with { Key = target.Key, HearingAt = target.HearingAt, DueAt = target.DueAt };
            var rejected = await fixture.Controller.ApplyHearingTask(fixture.Case.Id, invalid, default);
            Assert.IsType<ConflictObjectResult>(rejected.Result);
        }
        Assert.Equal(afterFirst, await Snapshot(selectedId));
        Assert.Equal(otherBefore, await Snapshot(otherId));
        Assert.False(await fixture.Sync());

        await fixture.Apply(remaining);
        db.ChangeTracker.Clear();
        var afterSecond = await Snapshot(otherId);
        await fixture.Apply(remaining);
        await fixture.Apply(initial);
        Assert.False(await fixture.Sync());
        var final = await fixture.Review();
        foreach (var choice in choices)
        {
            var row = Assert.Single(final.Items, item => item.Key == choice.Key);
            Assert.Equal(choice.TaskId, row.TaskId);
            Assert.Empty(row.Candidates);
            Assert.False(row.CanCreate);
            var task = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == choice.TaskId);
            Assert.Equal(fixture.Case.Id, task.ClientCaseId);
            Assert.Equal(due, task.DueAt);
            Assert.Equal("inProgress", task.Status);
            Assert.Equal("Встреча в суде", task.Title);
            Assert.Equal(fixture.User.Id, task.AssigneeUserId);
            Assert.Equal(new[] { "manual", $"case-deadline:{choice.Key}" }, JsonSerializer.Deserialize<string[]>(task.TagsJson));
            Assert.Equal(1, await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == task.Id));
        }
        Assert.Equal(4, await db.TaskJournalItems.CountAsync(task => task.ClientCaseId == fixture.Case.Id));
        Assert.Equal(2, await db.TaskJournalItems.CountAsync(task => task.ClientCaseId == fixture.Case.Id && task.DueAt == due));
        Assert.Equal(afterFirst, await Snapshot(selectedId));
        Assert.Equal(afterSecond, await Snapshot(otherId));
        Assert.Equal(foreignBefore, await Snapshot(foreign.Id));
    }

    [Fact]
    public async Task CourtTaskRules_CancelledSourceDoesNotDonateExplicitManualLinkToSimultaneousHearing()
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var original = new ClientCaseCourtEvent { Title = "Первое", ScheduledAt = fixture.HearingAt };
        fixture.Case.CourtEvents.Add(original);
        var manual = fixture.Manual(fixture.HearingAt);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        var slot = Assert.Single((await fixture.Review()).Items, row => row.Kind == "attendance");
        await fixture.Apply(new HearingTaskDecision(slot.Key, slot.HearingAt, slot.DueAt,
            manual.Id, Assert.Single(slot.Candidates).Version));
        var linked = JsonSerializer.Serialize(await db.TaskJournalItems.AsNoTracking().SingleAsync());
        original.MovementStatus = "cancelled";
        fixture.Case.CourtEvents.Add(new() { Title = "Второе", ScheduledAt = fixture.HearingAt });
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        var current = Assert.Single((await fixture.Review()).Items, row => row.Kind == "attendance");
        Assert.NotNull(current.TaskId);
        Assert.NotEqual(manual.Id, current.TaskId);
        Assert.Equal("Второе", current.SourceTitle);
        Assert.Empty(current.Candidates);
        Assert.Equal(linked, JsonSerializer.Serialize(await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == manual.Id)));
        Assert.Equal(1, await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == manual.Id));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CourtTaskRules_CancellationRetiresEveryOpenGeneratedCopyInOnePass(bool attendance)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        Assert.True(await fixture.Sync());
        var due = attendance ? fixture.HearingAt : fixture.HearingAt.AddDays(-3);
        var original = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.DueAt == due);
        async Task<TaskJournalItem> OldCopy(string status)
        {
            var copy = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == original.Id);
            var history = await db.TaskJournalComments.AsNoTracking().SingleAsync(comment =>
                comment.TaskJournalItemId == original.Id && comment.MetadataJson.Contains("hearingSource"));
            copy.Id = 0;
            copy.Status = status;
            copy.Result = status is "done" or "cancelled" ? "Решение сотрудника" : null;
            copy.CreatedAt = original.CreatedAt.AddDays(-1);
            copy.UpdatedAt = copy.CreatedAt;
            history.Id = 0;
            history.TaskJournalItemId = 0;
            copy.Comments.Add(history);
            db.TaskJournalItems.Add(copy);
            return copy;
        }
        var open = await OldCopy("inProgress");
        var done = await OldCopy("done");
        var cancelled = await OldCopy("cancelled");
        var manual = fixture.Manual(due);
        manual.TagsJson = original.TagsJson; // Copied labels do not establish provenance.
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        var untouched = new[] { manual.Id, done.Id, cancelled.Id };
        async Task<string> Snapshot() => JsonSerializer.Serialize(new
        {
            Tasks = await db.TaskJournalItems.AsNoTracking().Where(task => untouched.Contains(task.Id))
                .OrderBy(task => task.Id).ToArrayAsync(),
            History = await db.TaskJournalComments.AsNoTracking().Where(comment => untouched.Contains(comment.TaskJournalItemId))
                .OrderBy(comment => comment.Id).ToArrayAsync(),
        });
        var before = await Snapshot();
        var count = await db.TaskJournalItems.CountAsync();
        fixture.Case.NextHearingAt = null;
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        foreach (var id in new[] { original.Id, open.Id })
            Assert.Equal("cancelled", (await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == id)).Status);
        var historyCount = await db.TaskJournalComments.CountAsync();
        Assert.False(await fixture.Sync());
        Assert.Equal(historyCount, await db.TaskJournalComments.CountAsync());
        Assert.Equal(count, await db.TaskJournalItems.CountAsync());
        Assert.Equal(before, await Snapshot());
    }

    [Theory]
    [InlineData("attendance", false)]
    [InlineData("attendance", true)]
    [InlineData("preparation", false)]
    [InlineData("preparation", true)]
    public async Task CourtTaskRules_OneManualAtSameTimeCanBeAssignedToEitherHearingAfterSync(string kind, bool swap)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        fixture.Case.CourtEvents.Add(new() { Title = "Суд А", ScheduledAt = fixture.HearingAt, CourtCaseNumber = "2-41/2026" });
        fixture.Case.CourtEvents.Add(new() { Title = "Суд Б", ScheduledAt = fixture.HearingAt, CourtCaseNumber = "2-42/2026" });
        var due = kind == "attendance" ? fixture.HearingAt : fixture.HearingAt.AddDays(-3);
        var manual = fixture.Manual(due);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        var initialManual = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var manualBefore = JsonSerializer.Serialize(initialManual);
        HearingTaskRow[] Rows(HearingTaskReview review) => review.Items.Where(row => row.Kind == kind).ToArray();
        var before = Rows(await fixture.Review());
        Assert.Equal(2, before.Length);
        Assert.All(before, row => Assert.Equal(manual.Id, Assert.Single(row.Candidates).Id));
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        var after = Rows(await fixture.Review());
        Assert.Equal(2, after.Length);
        Assert.All(after, row => Assert.Equal(manual.Id, Assert.Single(row.Candidates).Id));
        Assert.Equal(2, await db.TaskJournalItems.CountAsync(task => task.DueAt == due));
        Assert.Equal(manualBefore, JsonSerializer.Serialize(await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == manual.Id)));
        var generated = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.DueAt == due && task.Id != manual.Id);
        var target = Assert.Single(after, row => row.TaskId == (swap ? generated.Id : manual.Id));
        var other = Assert.Single(after, row => row.Key != target.Key);
        var decision = new HearingTaskDecision(target.Key, target.HearingAt, target.DueAt,
            manual.Id, Assert.Single(target.Candidates).Version);
        var initialHistory = await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == generated.Id);
        await fixture.Apply(decision);
        db.ChangeTracker.Clear();
        var afterLink = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == manual.Id);
        await fixture.Apply(decision);
        Assert.False(await fixture.Sync());
        var final = Rows(await fixture.Review());
        Assert.Equal(manual.Id, final.Single(row => row.Key == target.Key).TaskId);
        Assert.Equal(generated.Id, final.Single(row => row.Key == other.Key).TaskId);
        Assert.All(final, row => Assert.Empty(row.Candidates));
        var stale = decision with { Key = other.Key, TaskVersion = Assert.Single(other.Candidates).Version };
        Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, stale, default)).Result);
        var updated = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == generated.Id);
        Assert.Equal((generated.AssigneeUserId, generated.DueAt, generated.Status, generated.BillingDecisionAt),
            (updated.AssigneeUserId, updated.DueAt, updated.Status, updated.BillingDecisionAt));
        Assert.Contains($"case-deadline:{other.Key}", updated.TagsJson);
        Assert.DoesNotContain($"case-deadline:{target.Key}", updated.TagsJson);
        Assert.Contains(other.SourceTitle, updated.Description);
        Assert.NotEqual(target.CourtCaseNumber, other.CourtCaseNumber);
        Assert.EndsWith($"ДЕЛО №{other.CourtCaseNumber}", updated.Title);
        Assert.Equal(initialManual.Title, afterLink.Title);
        Assert.Equal(initialHistory + (swap ? 1 : 0),
            await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == generated.Id));
        var linked = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == manual.Id);
        Assert.Contains($"case-deadline:{target.Key}", linked.TagsJson);
        Assert.Equal(1, await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == manual.Id));
        Assert.Equal(JsonSerializer.Serialize(afterLink), JsonSerializer.Serialize(linked));
        linked.TagsJson = initialManual.TagsJson;
        linked.UpdatedAt = initialManual.UpdatedAt;
        Assert.Equal(manualBefore, JsonSerializer.Serialize(linked));
        Assert.Equal(4, await db.TaskJournalItems.CountAsync());
    }

    [Theory]
    [InlineData("done")]
    [InlineData("billing")]
    [InlineData("control")]
    [InlineData("assignee")]
    [InlineData("manualEdit")]
    [InlineData("billingDecision")]
    [InlineData("comment")]
    [InlineData("time")]
    public async Task CourtTaskRules_ReassignRejectsProtectedOrChangedAutoTask(string change)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        fixture.Case.CourtEvents.Add(new() { Title = "Первое", ScheduledAt = fixture.HearingAt });
        fixture.Case.CourtEvents.Add(new() { Title = "Второе", ScheduledAt = fixture.HearingAt });
        var manual = fixture.Manual(fixture.HearingAt);
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var generated = await db.TaskJournalItems.SingleAsync(task => task.DueAt == fixture.HearingAt && task.Id != manual.Id);
        var target = Assert.Single((await fixture.Review()).Items, row => row.TaskId == generated.Id);
        var decision = new HearingTaskDecision(target.Key, target.HearingAt, target.DueAt,
            manual.Id, Assert.Single(target.Candidates).Version);
        switch (change)
        {
            case "done": generated.Status = "done"; break;
            case "billing": generated.BillingModeSnapshot = "fixed"; break;
            case "control": generated.IsUnderControl = true; break;
            case "assignee": generated.AssigneeUserId = (await CreateUserAsync(db, "second-lawyer@example.test", "Коллега")).Id; break;
            case "manualEdit": generated.Priority = "urgent"; break;
            case "billingDecision": generated.BillingDecisionAt = generated.CreatedAt.AddDays(1); break;
            case "comment":
                generated.Comments.Add(new TaskJournalComment { Kind = "comment", Text = "Saved work" });
                break;
            case "time":
                db.TaskTimeEntries.Add(new TaskTimeEntry
                {
                    TaskId = generated.Id,
                    StartedAtUtc = DateTime.UtcNow.AddMinutes(-5),
                    StoppedAtUtc = DateTime.UtcNow,
                });
                break;
        }
        await db.SaveChangesAsync();
        Assert.Empty((await fixture.Review()).Items.Single(row => row.Key == target.Key).Candidates);
        async Task<string> Snapshot() => JsonSerializer.Serialize(await db.TaskJournalItems.AsNoTracking()
            .OrderBy(task => task.Id).ToArrayAsync());
        var before = await Snapshot();
        Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, decision, default)).Result);
        Assert.Equal(before, await Snapshot());
        Assert.Empty(await db.TaskJournalComments.Where(comment => comment.TaskJournalItemId == manual.Id).ToArrayAsync());
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task CourtTaskRules_DuplicateActiveAutomationRetiresOnceWithoutErasingHistory(bool move, bool attendance)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        Assert.True(await fixture.Sync());
        var due = attendance ? fixture.HearingAt : fixture.HearingAt.AddDays(-3);
        var original = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.DueAt == due);
        var duplicate = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == original.Id);
        duplicate.Id = 0;
        duplicate.UpdatedAt = duplicate.CreatedAt.AddDays(-1);
        duplicate.Comments.Add(new TaskJournalComment
        {
            Kind = "system",
            Text = "Задача создана автоматически после назначения судебного заседания.",
        });
        var closed = fixture.Manual(due);
        closed.TagsJson = original.TagsJson;
        closed.Status = "done";
        closed.Result = "Прежний результат";
        closed.Comments.Add(new TaskJournalComment
        {
            Kind = "system",
            Text = "Задача создана автоматически после назначения судебного заседания.",
        });
        var manual = fixture.Manual(due);
        manual.TagsJson = original.TagsJson;
        db.TaskJournalItems.AddRange(duplicate, closed, manual);
        if (move) fixture.Case.NextHearingAt = fixture.HearingAt.AddDays(8);
        await db.SaveChangesAsync();
        async Task<string> Untouched() => JsonSerializer.Serialize(await db.TaskJournalItems.AsNoTracking()
            .Where(task => task.Id == closed.Id || task.Id == manual.Id).OrderBy(task => task.Id).ToArrayAsync());
        var before = await Untouched();
        Assert.True(await fixture.Sync());
        var historyCount = await db.TaskJournalComments.CountAsync();
        Assert.False(await fixture.Sync());
        Assert.Equal(historyCount, await db.TaskJournalComments.CountAsync());
        Assert.Equal(before, await Untouched());
        var active = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == original.Id);
        Assert.Equal("new", active.Status);
        Assert.Equal(move ? due.AddDays(8) : due, active.DueAt);
        Assert.Equal("cancelled", (await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == duplicate.Id)).Status);
        Assert.Equal(1, await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == duplicate.Id
            && comment.Kind == "system" && comment.Text.Contains("Дублирующая")));
        Assert.Equal(5, await db.TaskJournalItems.CountAsync());
    }

    [Theory]
    [InlineData("attendance", false, false)]
    [InlineData("attendance", false, true)]
    [InlineData("attendance", true, false)]
    [InlineData("attendance", true, true)]
    [InlineData("preparation", false, false)]
    [InlineData("preparation", false, true)]
    [InlineData("preparation", true, false)]
    [InlineData("preparation", true, true)]
    public async Task CourtTaskRules_ProtectedOldDateNeverDisplacesOrClaimsCurrentDate(
        string kind, bool trackedTime, bool hasCurrent)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var due = kind == "attendance" ? fixture.HearingAt : fixture.HearingAt.AddDays(-3);
        var manual = fixture.Manual(due, bound: false);
        if (!hasCurrent) db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var initial = Assert.Single((await fixture.Review()).Items, row => row.Kind == kind);
        if (hasCurrent) Assert.NotNull(initial.TaskId);
        else Assert.Equal(manual.Id, Assert.Single(initial.Candidates).Id);

        // A second, older automation for this very same source is discovered after the move.
        var old = fixture.Manual(due.AddDays(-8));
        old.CreatedAt = DateTime.UtcNow.AddDays(-8);
        old.Status = "new";
        old.TagsJson = JsonSerializer.Serialize(new[] { "case-deadline", $"case-deadline:{initial.Key}", "судебное-заседание" });
        old.Comments.Add(new TaskJournalComment
        {
            Kind = "system",
            Text = "Задача создана автоматически после назначения судебного заседания.",
            CreatedAt = old.CreatedAt,
        });
        if (trackedTime)
        {
            var colleague = await CreateUserAsync(db, "hearing-time@example.test", "Коллега");
            old.AuthorUserId = old.AssigneeUserId = colleague.Id;
            db.TaskTimeEntries.Add(new TaskTimeEntry
            {
                Task = old,
                UserId = colleague.Id,
                StartedAtUtc = old.CreatedAt,
                StoppedAtUtc = old.CreatedAt.AddMinutes(20),
            });
        }
        else old.Comments.Add(new TaskJournalComment { Kind = "comment", Text = "Позиция юриста" });
        db.TaskJournalItems.Add(old);
        await db.SaveChangesAsync();
        async Task<string> Snapshot() => JsonSerializer.Serialize(new
        {
            Tasks = await db.TaskJournalItems.AsNoTracking().OrderBy(task => task.Id).ToArrayAsync(),
            History = await db.TaskJournalComments.AsNoTracking().OrderBy(comment => comment.Id).ToArrayAsync(),
            Participants = await db.TaskJournalParticipants.AsNoTracking().OrderBy(item => item.Id).ToArrayAsync(),
            Time = await db.TaskTimeEntries.AsNoTracking().OrderBy(entry => entry.Id).ToArrayAsync(),
        });
        var before = await Snapshot();
        for (var pass = 0; pass < 3; pass++)
        {
            if (pass > 0) Assert.False(await fixture.Sync());
            var row = Assert.Single((await fixture.Review()).Items, row => row.Kind == kind);
            Assert.Equal(initial.Key, row.Key);
            Assert.Equal(fixture.HearingAt, row.HearingAt);
            Assert.Equal(due, row.DueAt);
            Assert.Equal(hasCurrent ? "existing" : "mismatch", row.Status);
            int? expectedId = hasCurrent ? initial.TaskId : trackedTime ? null : old.Id;
            Assert.Equal(expectedId, row.TaskId);
            Assert.False(row.CanCreate);
            Assert.Empty(row.Candidates);
            Assert.Equal(before, await Snapshot());
        }
        if (!hasCurrent)
        {
            var create = new HearingTaskDecision(initial.Key, initial.HearingAt, due);
            var link = create with { TaskId = manual.Id, TaskVersion = Assert.Single(initial.Candidates).Version };
            foreach (var decision in new[] { create, link })
                Assert.IsType<ConflictObjectResult>((await fixture.Controller.ApplyHearingTask(fixture.Case.Id, decision, default)).Result);
            Assert.Equal(before, await Snapshot());
        }
    }

    [Theory]
    [InlineData("attendance", "done", false, false)]
    [InlineData("attendance", "done", true, true)]
    [InlineData("attendance", "cancelled", false, true)]
    [InlineData("attendance", "cancelled", true, false)]
    [InlineData("preparation", "done", false, true)]
    [InlineData("preparation", "done", true, false)]
    [InlineData("preparation", "cancelled", false, false)]
    [InlineData("preparation", "cancelled", true, true)]
    public async Task CourtTaskRules_UserClosureForCurrentSittingOutranksOldOpenAutomation(
        string kind, string status, bool protectOld, bool legacy)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        Assert.True(await fixture.Sync());
        var initial = Assert.Single((await fixture.Review()).Items, row => row.Kind == kind);
        var current = await db.TaskJournalItems.Include(task => task.Comments).SingleAsync(task => task.Id == initial.TaskId);
        var old = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == current.Id);
        old.Id = 0;
        old.DueAt = initial.DueAt.AddDays(-8);
        old.Comments.Add(new TaskJournalComment
        {
            Kind = "system",
            Text = "Задача создана автоматически после назначения судебного заседания.",
        });
        if (protectOld) old.Comments.Add(new TaskJournalComment { Kind = "comment", Text = "Работа по прежней дате" });
        db.TaskJournalItems.Add(old);
        var history = Assert.Single(current.Comments, entry => entry.MetadataJson.Contains("hearingSource"));
        if (legacy) history.MetadataJson = "{}";
        current.Status = status;
        current.Result = "Решение сотрудника по текущему заседанию";
        current.Comments.Add(new TaskJournalComment { Kind = "comment", Text = current.Result });
        await db.SaveChangesAsync();

        async Task<string> Preserved() => JsonSerializer.Serialize(new
        {
            Tasks = await db.TaskJournalItems.AsNoTracking().Where(task => protectOld || task.Id != old.Id)
                .OrderBy(task => task.Id).ToArrayAsync(),
            History = await db.TaskJournalComments.AsNoTracking().Where(entry => protectOld || entry.TaskJournalItemId != old.Id)
                .OrderBy(entry => entry.Id).ToArrayAsync(),
        });
        async Task CheckWizard()
        {
            var row = Assert.Single((await fixture.Review()).Items, row => row.Key == initial.Key);
            Assert.Equal(current.Id, row.TaskId);
            Assert.Equal(status, row.Status);
            Assert.Equal(initial.DueAt, row.DueAt);
            Assert.False(row.CanCreate);
            Assert.Empty(row.Candidates);
        }
        var before = await Preserved();
        await CheckWizard();
        Assert.Equal(!protectOld, await fixture.Sync());
        await CheckWizard();
        var count = await db.TaskJournalComments.CountAsync();
        Assert.False(await fixture.Sync());
        await CheckWizard();
        Assert.Equal(before, await Preserved());
        Assert.Equal(count, await db.TaskJournalComments.CountAsync());
        Assert.Equal(3, await db.TaskJournalItems.CountAsync());
        var stale = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == old.Id);
        Assert.Equal(initial.DueAt.AddDays(-8), stale.DueAt);
        Assert.Equal(protectOld ? "new" : "cancelled", stale.Status);
        Assert.Equal(protectOld ? 0 : 1, await db.TaskJournalComments.CountAsync(entry =>
            entry.TaskJournalItemId == old.Id && entry.Kind == "system" && entry.Text.Contains("Дублирующая")));
    }

    [Theory]
    [InlineData("attendance")]
    [InlineData("preparation")]
    public async Task CourtTaskRules_AutomaticCancellationsAllowRestoredSourceAndKeepHistory(string kind)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        Assert.True(await fixture.Sync());
        var slot = Assert.Single((await fixture.Review()).Items, row => row.Kind == kind);
        var duplicate = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == slot.TaskId);
        duplicate.Id = 0;
        duplicate.Comments.Add(new TaskJournalComment
        {
            Kind = "system",
            Text = "Задача создана автоматически после назначения судебного заседания.",
        });
        db.TaskJournalItems.Add(duplicate);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.Equal("cancelled", duplicate.Status);
        Assert.Contains("Дублирующая", duplicate.Result);
        fixture.Case.NextHearingAt = null;
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        var retiredIds = await db.TaskJournalItems.AsNoTracking().Where(task => task.Status == "cancelled")
            .Select(task => task.Id).ToArrayAsync();
        Assert.Equal(3, retiredIds.Length);
        async Task<string> Retired() => JsonSerializer.Serialize(new
        {
            Tasks = await db.TaskJournalItems.AsNoTracking().Where(task => retiredIds.Contains(task.Id))
                .OrderBy(task => task.Id).ToArrayAsync(),
            History = await db.TaskJournalComments.AsNoTracking().Where(entry => retiredIds.Contains(entry.TaskJournalItemId))
                .OrderBy(entry => entry.Id).ToArrayAsync(),
        });
        var before = await Retired();
        fixture.Case.NextHearingAt = fixture.HearingAt;
        await db.SaveChangesAsync();
        Assert.All((await fixture.Review()).Items, row => Assert.True(row.CanCreate));
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        Assert.Equal(before, await Retired());
        Assert.Equal(5, await db.TaskJournalItems.CountAsync());
        var restored = Assert.Single((await fixture.Review()).Items, row => row.Key == slot.Key);
        Assert.Equal("existing", restored.Status);
        Assert.NotNull(restored.TaskId);
        Assert.DoesNotContain(restored.TaskId.Value, retiredIds);
        Assert.Equal(slot.DueAt, restored.DueAt);
    }

    [Theory]
    [InlineData("attendance", "done")]
    [InlineData("attendance", "cancelled")]
    [InlineData("preparation", "done")]
    [InlineData("preparation", "cancelled")]
    public async Task CourtTaskRules_ManualAtNewDateSurvivesClosedAutomationForPriorSitting(string kind, string status)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        Assert.True(await fixture.Sync());
        var slot = Assert.Single((await fixture.Review()).Items, row => row.Kind == kind);
        var prior = await db.TaskJournalItems.SingleAsync(task => task.Id == slot.TaskId);
        prior.Status = status;
        prior.Result = "Заседание на прежнюю дату";
        fixture.Case.NextHearingAt = fixture.HearingAt.AddDays(8);
        var manual = fixture.Manual(slot.DueAt.AddDays(8));
        db.TaskJournalItems.Add(manual);
        await db.SaveChangesAsync();
        async Task<string> Preserved() => JsonSerializer.Serialize(new
        {
            Tasks = await db.TaskJournalItems.AsNoTracking().Where(task => task.Id == prior.Id || task.Id == manual.Id)
                .OrderBy(task => task.Id).ToArrayAsync(),
            History = await db.TaskJournalComments.AsNoTracking().Where(entry =>
                entry.TaskJournalItemId == prior.Id || entry.TaskJournalItemId == manual.Id).OrderBy(entry => entry.Id).ToArrayAsync(),
        });
        var before = await Preserved();
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        Assert.Equal(before, await Preserved());
        Assert.Equal(3, await db.TaskJournalItems.CountAsync());
        var current = Assert.Single((await fixture.Review()).Items, row => row.Key == slot.Key);
        Assert.Equal(manual.Id, current.TaskId);
        Assert.Equal(manual.Id, Assert.Single(current.Candidates).Id);
        Assert.False(current.CanCreate);
    }

    [Theory]
    [InlineData("done", false)]
    [InlineData("cancelled", false)]
    [InlineData("done", true)]
    [InlineData("cancelled", true)]
    public async Task CourtTaskRules_LegacyThreeDayPreparationSurvivesPolicyChangeButNotActualMove(string status, bool allDay)
    {
        await using var db = await CreateContextAsync();
        var fixture = await SeedCourtTaskRules(db);
        var hearing = new ClientCaseCourtEvent
        {
            Title = "Слушание",
            ScheduledAt = allDay ? fixture.HearingAt.Date : fixture.HearingAt,
            AllDay = allDay,
        };
        fixture.Case.CourtEvents.Add(hearing);
        await db.SaveChangesAsync();
        var oldDue = (allDay ? hearing.ScheduledAt.AddHours(9) : hearing.ScheduledAt).AddDays(-3);
        var old = fixture.Manual(oldDue);
        old.Title = "Подготовиться к заседанию";
        old.Status = status;
        old.Result = "Решение юриста";
        old.TagsJson = JsonSerializer.Serialize(new[] { "case-deadline", $"case-deadline:court-event-{hearing.Id}", "судебное-заседание" });
        old.Comments.Add(new TaskJournalComment
        {
            Kind = "system",
            Text = "Задача создана автоматически после назначения судебного заседания.",
            MetadataJson = "{}",
        });
        db.TaskJournalItems.Add(old);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = CourtTaskSettings.Key,
            Value = new CourtTaskSettings { PreparationDays = 5, AttendanceEnabled = false }.Serialize(),
        });
        await db.SaveChangesAsync();
        var before = JsonSerializer.Serialize(await db.TaskJournalItems.AsNoTracking().SingleAsync());
        Assert.False(await fixture.Sync());
        var existing = Assert.Single((await fixture.Review()).Items, row => row.Kind == "preparation");
        Assert.Equal(old.Id, existing.TaskId);
        Assert.Equal(status, existing.Status);
        Assert.False(existing.CanCreate);
        // H+2 minus five days is exactly the old due time. The sitting nevertheless changed.
        hearing.ScheduledAt = hearing.ScheduledAt.AddDays(2);
        await db.SaveChangesAsync();
        Assert.True(await fixture.Sync());
        Assert.False(await fixture.Sync());
        var replacement = await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id != old.Id);
        Assert.Equal(oldDue, replacement.DueAt);
        Assert.Equal("new", replacement.Status);
        Assert.Equal(before, JsonSerializer.Serialize(await db.TaskJournalItems.AsNoTracking().SingleAsync(task => task.Id == old.Id)));
        Assert.Equal(1, await db.TaskJournalComments.CountAsync(comment => comment.TaskJournalItemId == old.Id));
    }
}
