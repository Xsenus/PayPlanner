using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class YandexCalendarSyncServiceTests
{
    [Theory]
    [InlineData("20261208", "235900", false)]
    [InlineData("20261209", "000000", true)]
    public async Task Inbound_ConfiguredFirstDayStartsAtLocalMidnight(string eventDay, string startTime, bool shouldImport)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-first-day@example.test", "admin");
        await SetUserTimeZoneAsync(db, user.Id, "Asia/Novosibirsk");
        var connection = await CreateConnectionAsync(db, user.Id, new DateTime(2026, 12, 9, 0, 0, 0, DateTimeKind.Utc));
        var calendar = await CreateCalendarAsync(db, connection.Id, "first-day", "Тестовый календарь");
        var report = BuildYandexReportResponse(calendar.CalendarUrl, "native-uid", $"""
BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:native-uid
DTSTART;TZID=Asia/Novosibirsk:{eventDay}T{startTime}
DURATION:PT30M
SUMMARY:Первый день синхронизации
END:VEVENT
END:VCALENDAR
""");
        var handler = new RecordingYandexHandler(reportResponse: report);
        var service = CreateService(db, new FakeHttpClientFactory(handler));

        var first = await service.SyncDueConnectionsAsync(1);
        Assert.Equal(0, first.ErrorCount);
        Assert.Equal(shouldImport ? 1 : 0, first.ImportedEvents);
        await MakeYandexConnectionDueAsync(db, connection.Id);
        var repeat = await service.SyncDueConnectionsAsync(1);
        Assert.Equal(0, repeat.ErrorCount);
        Assert.Equal(0, repeat.ImportedEvents);

        if (shouldImport)
        {
            var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
            Assert.Equal(new DateTime(2026, 12, 8, 17, 0, 0, DateTimeKind.Utc), task.DueAt);
            Assert.Equal(task.Id, (await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync()).TaskJournalItemId);
            await service.SyncTaskForConnectedUsersAsync(task.Id, CancellationToken.None);
            Assert.Equal("active", (await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
        }
        else
        {
            Assert.False(await db.TaskJournalItems.AnyAsync());
            Assert.False(await db.YandexCalendarTaskLinks.AnyAsync());
        }
        Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put || request.Method == HttpMethod.Delete);
    }

    [Fact]
    public async Task Inbound_NewEventCreatesOneInternalTaskAndAConfirmedEditUpdatesIt()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "calendar-inbound@example.local", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "cal-07", "Тестовый календарь");
        var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Встреча", "первая строка\\nвторая строка", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));

        var first = await service.SyncDueConnectionsAsync(1);
        Assert.Equal(0, first.ErrorCount);
        Assert.Equal(1, first.ImportedEvents);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(TaskClientBillingClassification.Internal, task.ClientBillingClassification);
        Assert.Null(task.ClientId);
        Assert.Null(task.LegalEntityId);
        Assert.Null(task.ClientCaseId);
        Assert.Null(task.BillingContractId);
        Assert.Null(task.BillingInvoiceId);
        Assert.Equal(user.Id, task.AssigneeUserId);
        Assert.Equal("Встреча", task.Title);
        Assert.Equal("первая строка\nвторая строка", task.Description);
        Assert.Equal(new DateTime(2026, 12, 9, 2, 0, 0, DateTimeKind.Utc), task.DueAt);
        var link = await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync();
        Assert.Equal(task.Id, link.TaskJournalItemId);
        Assert.Equal("native-uid", link.YandexEventId);
        Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put);

        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);
        Assert.Single(await db.TaskJournalItems.AsNoTracking().ToListAsync());
        Assert.Single(await db.YandexCalendarTaskLinks.AsNoTracking().ToListAsync());

        handler.ReportResponse = NativeYandexReport(calendar, "Из Яндекса", "Обновлено", "103000");
        await db.TaskJournalItems.Where(item => item.Id == task.Id).ExecuteUpdateAsync(change => change
            .SetProperty(item => item.Title, "Правка CRM").SetProperty(item => item.UpdatedAt, DateTime.UtcNow));
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        var review = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        Assert.Equal("Правка CRM", review.CrmTitle);
        Assert.Equal("Из Яндекса", review.Title);
        Assert.Equal("Обновлено", review.Description);
        Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put);

        await MakeYandexConnectionDueAsync(db, connection.Id);
        await service.SyncDueConnectionsAsync(1);
        Assert.Equal(review.Id, Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges).Id);
        handler.ReportResponse = NativeYandexReport(calendar, "Более новая версия из Яндекса", "Обновлено", "103000");
        Assert.False(await service.ResolvePendingChangeAsync(user.Id, review.Id, true, review.CrmVersion, default));
        var updatedProposal = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        Assert.NotEqual(review.Id, updatedProposal.Id);
        await db.TaskJournalItems.Where(item => item.Id == task.Id).ExecuteUpdateAsync(change => change
            .SetProperty(item => item.UpdatedAt, updatedProposal.CrmVersion.AddSeconds(2)));
        db.ChangeTracker.Clear();
        Assert.False(await service.ResolvePendingChangeAsync(user.Id, updatedProposal.Id, true, updatedProposal.CrmVersion, default));
        var currentReview = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        Assert.True(await service.ResolvePendingChangeAsync(user.Id, currentReview.Id, true, currentReview.CrmVersion, default));
        Assert.True(await service.ResolvePendingChangeAsync(user.Id, currentReview.Id, true, currentReview.CrmVersion, default));
        var editedTask = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(task.Id, editedTask.Id);
        Assert.Equal("Более новая версия из Яндекса", editedTask.Title);
        Assert.Equal("Обновлено", editedTask.Description);
        Assert.Equal(new DateTime(2026, 12, 9, 3, 30, 0, DateTimeKind.Utc), editedTask.DueAt);
        Assert.Equal(30, editedTask.PlannedDurationMinutes);
        Assert.Equal(link.Id, (await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync()).Id);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Inbound_ChangeDecisionHttpValidatesTheRequestAndPersistsTheChoice(bool accept)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "yandex-decision-http@example.local", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "decision-cal", "Календарь сроков");
        var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Встреча", "", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();

        handler.ReportResponse = NativeYandexReport(calendar, "Встреча", "", "103000");
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        var proposal = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);

        using var server = new TestServer(new WebHostBuilder().UseEnvironment("Testing")
            .ConfigureServices(services =>
            {
                services.AddSingleton(db);
                services.AddSingleton<IYandexCalendarSyncService>(service);
                services.AddAuthorization();
                services.AddControllers().AddApplicationPart(typeof(YandexCalendarController).Assembly);
            }).Configure(app =>
            {
                app.UseApiErrorContract(app.ApplicationServices.GetRequiredService<IWebHostEnvironment>());
                app.UseRouting();
                app.Use(next => context =>
                {
                    context.User = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(ClaimTypes.NameIdentifier, user.Id.ToString())], "calendar-fixture"));
                    return next(context);
                });
                app.UseAuthorization();
                app.UseEndpoints(endpoints => endpoints.MapControllers());
            }));
        using var client = server.CreateClient();
        var decisionPath = $"/api/yandex-calendar/changes/{proposal.Id}/decision";
        using var missingVersion = await client.PostAsJsonAsync(decisionPath, new { accept });
        using var missingDecision = await client.PostAsJsonAsync(decisionPath, new { proposal.CrmVersion });
        Assert.Equal(HttpStatusCode.BadRequest, missingVersion.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, missingDecision.StatusCode);
        Assert.Equal("pending", (await db.YandexCalendarSyncLogs.AsNoTracking().SingleAsync(item => item.Id == proposal.Id)).Status);

        if (accept)
        {
            handler.ReportStatus = HttpStatusCode.Forbidden;
            using var unavailable = await client.PostAsJsonAsync(decisionPath, new { accept, proposal.CrmVersion });
            Assert.Equal(HttpStatusCode.ServiceUnavailable, unavailable.StatusCode);
            var problem = await unavailable.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>();
            Assert.Equal("YandexCalendarReviewUnavailable", problem.GetProperty("code").GetString());
            Assert.Equal("pending", (await db.YandexCalendarSyncLogs.AsNoTracking().SingleAsync(item => item.Id == proposal.Id)).Status);
            Assert.Equal(task.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
            handler.ReportStatus = (HttpStatusCode)207;
        }

        using var decided = await client.PostAsJsonAsync(decisionPath, new { accept, proposal.CrmVersion });
        Assert.Equal(HttpStatusCode.OK, decided.StatusCode);
        var status = Assert.IsType<YandexCalendarStatusDto>(await decided.Content.ReadFromJsonAsync<YandexCalendarStatusDto>());
        Assert.Empty(status.PendingChanges);
        Assert.Equal(accept ? "accepted" : "rejected",
            (await db.YandexCalendarSyncLogs.AsNoTracking().SingleAsync(item => item.Id == proposal.Id)).Status);
        Assert.Equal(accept ? task.DueAt.AddMinutes(90) : task.DueAt,
            (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DirectDeadlinePolicy_YandexKeepsPendingChoiceWhenExecutorIsDeselectedWithoutEffectiveTaskEditRights(bool accept)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "executor-deadline@example.test", "calendar-editor");
        var author = await CreateUserAsync(db, "author-deadline@example.test", "admin");
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Calendar, CanView = true, CanEdit = true },
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Tasks, CanView = true, CanCreate = true, CanEdit = true });
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorEditing", Value = "true" },
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.deadlineChangeReviewerUserId", Value = author.Id.ToString() });
        await db.SaveChangesAsync();
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "deadline-choice", "Календарь сроков");
        var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Встреча", "Обсуждение", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);
        var task = await db.TaskJournalItems.SingleAsync();
        task.AuthorUserId = author.Id;
        task.AuthorName = author.FullName;
        task.AssigneeUserId = user.Id;
        await db.SaveChangesAsync();
        var originalDue = task.DueAt;
        db.ChangeTracker.Clear();

        handler.ReportResponse = NativeYandexReport(calendar, "Чужая правка", "Новое описание", "103000");
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        var original = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{author.Id}]" });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var pending = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        Assert.Equal(original.Id, pending.Id);
        Assert.True(await service.ResolvePendingChangeAsync(user.Id, pending.Id, accept, pending.CrmVersion, default));
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(originalDue, saved.DueAt);
        Assert.Equal("Встреча", saved.Title);
        Assert.Equal("Обсуждение", saved.Description);
        var requests = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToListAsync();
        if (accept)
        {
            var change = Assert.Single(requests);
            Assert.Equal(author.Id, change.ReviewerUserId);
            Assert.Equal(user.Id, change.RequestedByUserId);
            Assert.Equal(originalDue.AddMinutes(90), change.RequestedDueAt);
        }
        else
        {
            Assert.Empty(requests);
            Assert.Equal("active", (await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
        }
    }

    [Theory]
    [InlineData(false, false, null)]
    [InlineData(true, false, null)]
    [InlineData(false, true, null)]
    [InlineData(true, true, null)]
    [InlineData(false, false, true)]
    [InlineData(false, true, true)]
    [InlineData(false, false, false)]
    [InlineData(true, true, false)]
    public async Task DirectDeadlinePolicy_YandexConfirmationHonorsSelectedAdminOnlyForKnownActor(
        bool delegatedCalendar, bool selectedAdmin, bool? restrictedActor)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "yandex-deadline-actor@example.test", "admin");
        var reviewer = await CreateUserAsync(db, "yandex-deadline-reviewer@example.test", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "deadline-cal07", "Календарь сроков");
        var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Встреча", "Обсуждение", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.deadlineChangeReviewerUserId", Value = reviewer.Id.ToString() });
        if (restrictedActor.HasValue)
            db.SystemSettings.AddRange(
                new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
                new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{(restrictedActor.Value ? user.Id : reviewer.Id)}]" });
        if (selectedAdmin)
            db.SystemSettings.Add(new SystemSetting { Key = "tasks.deadlineChangeAdminExceptionRoleIds", Value = $"[{user.RoleId}]" });
        await db.SaveChangesAsync();

        handler.ReportResponse = NativeYandexReport(calendar, "Встреча", "Обсуждение", "103000");
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        Assert.Empty(await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToListAsync());
        var proposal = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        if (delegatedCalendar)
        {
            await db.YandexCalendarSyncCalendars.Where(item => item.Id == calendar.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.OwnerUserId, reviewer.Id));
            var denied = await Assert.ThrowsAnyAsync<InvalidOperationException>(
                () => service.ResolvePendingChangeAsync(user.Id, proposal.Id, true, proposal.CrmVersion, default));
            Assert.Contains("Редактор события в общем календаре неизвестен", denied.Message);
            Assert.Empty(await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToListAsync());
            Assert.Equal(task.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
            Assert.DoesNotContain(handler.Requests, eventRequest => eventRequest.Method == HttpMethod.Put);
            return;
        }
        Assert.True(await service.ResolvePendingChangeAsync(user.Id, proposal.Id, true, proposal.CrmVersion, default));
        Assert.True(await service.ResolvePendingChangeAsync(user.Id, proposal.Id, true, proposal.CrmVersion, default));

        if (selectedAdmin || restrictedActor == false)
        {
            Assert.Empty(await db.TaskJournalDeadlineChangeRequests.AsNoTracking().ToListAsync());
            Assert.Equal(task.DueAt.AddMinutes(90), (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
            return;
        }
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(reviewer.Id, request.ReviewerUserId);
        Assert.Equal(user.Id, request.RequestedByUserId);
        Assert.Equal(task.DueAt.AddMinutes(90), request.RequestedDueAt);
        Assert.Equal(task.DueAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        Assert.DoesNotContain(handler.Requests, eventRequest => eventRequest.Method == HttpMethod.Put);
        Assert.Empty((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Inbound_RemoteDeletionRequiresDecisionAndPreservesCrmTask(bool accept)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "cal07-delete@example.local", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "cal-07-deletion", "Тестовый календарь");
        var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Удаляемое событие", "", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);

        handler.ReportResponse = $"""
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>{calendar.CalendarUrl}native-uid.ics</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>
</D:multistatus>
""";
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        var proposal = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        Assert.True(proposal.Deleted);
        Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put);
        Assert.True(await service.ResolvePendingChangeAsync(user.Id, proposal.Id, accept, proposal.CrmVersion, default));

        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        Assert.Equal(proposal.TaskId, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Id);
        Assert.Empty((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);
        Assert.Equal(accept ? 0 : 1, handler.Requests.Count(request => request.Method == HttpMethod.Put));
        Assert.Equal(accept ? "yandex-detached" : "active", (await db.YandexCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
    }

    [Fact]
    public async Task Inbound_ReplayDoesNotRecreateTaskHiddenBySoftDelete()
    {
        await using var sqlite = new SqliteConnection("Data Source=:memory:");
        await sqlite.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(sqlite).Options;
        await using var db = new PaymentContext(options, useObjectAuditModel: true);
        await db.Database.EnsureCreatedAsync();
        var user = await CreateUserAsync(db, "cal07-hidden@example.local", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "cal-07-hidden", "Тестовый календарь");
        var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Скрытая задача", "", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);

        var task = await db.TaskJournalItems.SingleAsync();
        db.Entry(task).Property("IsDeleted").CurrentValue = true;
        await db.SaveChangesAsync();
        await MakeYandexConnectionDueAsync(db, connection.Id);
        var repeat = await service.SyncDueConnectionsAsync(1);
        Assert.Equal(0, repeat.ErrorCount);
        Assert.Equal(0, repeat.ImportedEvents);
        Assert.Empty(await db.TaskJournalItems.ToListAsync());
        Assert.Single(await db.TaskJournalItems.IgnoreQueryFilters().ToListAsync());
        Assert.Single(await db.YandexCalendarTaskLinks.IgnoreQueryFilters().ToListAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Inbound_TwoIndependentContextsImportTheSameEventOnlyOnce(bool postgreSql)
    {
        await using var templates = new CurrentModelDatabaseTemplates();
        await using var lease = postgreSql ? await templates.PostgreSql.CreateDatabaseAsync("pp_calendar_yandex_") : null;
        var file = postgreSql ? null : Path.GetTempFileName();
        var options = postgreSql ? null : new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(new SqliteConnectionStringBuilder { DataSource = file!, Pooling = false }.ToString()).Options;
        PaymentContext Context() => postgreSql
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease!.ConnectionString).Options)
            : new PaymentContext(options!, useObjectAuditModel: false);
        try
        {
            await using var setup = Context();
            if (!postgreSql) await setup.Database.EnsureCreatedAsync();
            var user = await CreateUserAsync(setup, "cal07-concurrent@example.local", "admin");
            var connection = await CreateConnectionAsync(setup, user.Id);
            var calendar = await CreateCalendarAsync(setup, connection.Id, "cal-07-race", "Тестовый календарь");
            var barrier = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var received = 0;
            var report = NativeYandexReport(calendar, "Одно событие", "", "090000");

            async Task<YandexCalendarSchedulerRunResult> RunAsync()
            {
                await using var db = Context();
                using var handler = new ConcurrentInboundHandler(report, async ct =>
                {
                    if (Interlocked.Increment(ref received) == 2) barrier.TrySetResult(true);
                    await barrier.Task.WaitAsync(TimeSpan.FromSeconds(20), ct);
                });
                var service = CreateService(db, new FakeHttpClientFactory(handler));
                return await service.SyncDueConnectionsAsync(1);
            }

            var results = await Task.WhenAll(RunAsync(), RunAsync());
            var diagnostics = await setup.YandexCalendarSyncLogs.AsNoTracking().Where(log => log.Status == "error")
                .Select(log => log.DetailsJson).ToListAsync();
            Assert.True(results.All(result => result.ErrorCount == 0), string.Join(Environment.NewLine, diagnostics));
            Assert.Equal(1, results.Sum(result => result.ImportedEvents));
            Assert.Single(await setup.TaskJournalItems.AsNoTracking().ToListAsync());
            Assert.Single(await setup.YandexCalendarTaskLinks.AsNoTracking().ToListAsync());
            Assert.Single(await setup.YandexCalendarSyncLogs.AsNoTracking().Where(log => log.Operation == "create-task").ToListAsync());
        }
        finally
        {
            if (file is not null) File.Delete(file);
        }
    }

    [Theory]
    [InlineData("tasks")]
    [InlineData("connection")]
    public async Task Inbound_RechecksAccessAfterProviderRead(string revoke)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "cal07-read-revocation@example.local", "calendar-editor");
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Calendar, CanView = true, CanEdit = true },
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Tasks, CanView = true, CanCreate = true, CanEdit = true });
        await db.SaveChangesAsync();
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "cal-07-revoked", "Тестовый календарь");
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(db.Database.GetDbConnection()).Options;
        using var handler = new ConcurrentInboundHandler(NativeYandexReport(calendar, "Задача после отзыва", "", "090000"), async ct =>
        {
            await using var other = new PaymentContext(options, useObjectAuditModel: false);
            if (revoke == "tasks")
            {
                await other.RolePermissions.Where(permission => permission.RoleId == user.RoleId &&
                        permission.Section == RolePermissionCatalog.Tasks)
                    .ExecuteUpdateAsync(change => change.SetProperty(permission => permission.CanCreate, false), ct);
            }
            else
            {
                await other.YandexCalendarConnections.Where(item => item.Id == connection.Id)
                    .ExecuteUpdateAsync(change => change.SetProperty(item => item.SyncEnabled, false), ct);
            }
        });
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        var run = await service.SyncDueConnectionsAsync(1);
        Assert.Equal(0, run.ErrorCount);
        Assert.Equal(0, run.ImportedEvents);
        Assert.Empty(await db.TaskJournalItems.AsNoTracking().ToListAsync());
        Assert.Empty(await db.YandexCalendarTaskLinks.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task Inbound_CreationRollsBackTaskAndLinkIfSecondSaveFails()
    {
        await using var connectionToDb = new SqliteConnection("Data Source=:memory:");
        await connectionToDb.OpenAsync();
        var fault = new NativeLinkSaveFailure();
        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connectionToDb).AddInterceptors(fault).Options;
        await using var db = new PaymentContext(options, useObjectAuditModel: false);
        await db.Database.EnsureCreatedAsync();
        var user = await CreateUserAsync(db, "cal07-rollback@example.local", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "cal-07-rollback", "Тестовый календарь");
        using var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Задача для повтора", "", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));

        var failure = await service.SyncDueConnectionsAsync(1);
        Assert.Equal(1, failure.ErrorCount);
        Assert.Equal(0, failure.ImportedEvents);
        Assert.Empty(await db.TaskJournalItems.AsNoTracking().ToListAsync());
        Assert.Empty(await db.YandexCalendarTaskLinks.AsNoTracking().ToListAsync());
        Assert.Contains(await db.YandexCalendarSyncLogs.AsNoTracking().ToListAsync(),
            log => log.Operation == "import" && log.Status == "error");
        Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put);

        await MakeYandexConnectionDueAsync(db, connection.Id);
        var retry = await service.SyncDueConnectionsAsync(1);
        Assert.Equal(0, retry.ErrorCount);
        Assert.Equal(1, retry.ImportedEvents);
        Assert.Single(await db.TaskJournalItems.AsNoTracking().ToListAsync());
        Assert.Single(await db.YandexCalendarTaskLinks.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task Inbound_ProviderRevocationKeepsPendingReviewAndDoesNotExportOverIt()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "cal07-provider-revocation@example.local", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "cal-07-provider-revoked", "Тестовый календарь");
        using var handler = new RecordingYandexHandler(reportResponse: NativeYandexReport(calendar, "Исходное событие", "", "090000"));
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);
        handler.ReportResponse = NativeYandexReport(calendar, "Правка в календаре", "", "090000");
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(0, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        var change = Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges);

        handler.ReportStatus = HttpStatusCode.Forbidden;
        await Assert.ThrowsAsync<YandexCalendarReviewUnavailableException>(() =>
            service.ResolvePendingChangeAsync(user.Id, change.Id, true, change.CrmVersion, default));
        await MakeYandexConnectionDueAsync(db, connection.Id);
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ErrorCount);
        Assert.Equal("Исходное событие", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Title);
        Assert.Equal(change.Id, Assert.Single((await service.GetStatusAsync(user.Id, CreateHttpRequest(user.Id))).PendingChanges).Id);
        Assert.DoesNotContain(handler.Requests, request => request.Method == HttpMethod.Put);

        handler.ReportStatus = (HttpStatusCode)207;
        Assert.True(await service.ResolvePendingChangeAsync(user.Id, change.Id, true, change.CrmVersion, default));
        Assert.Equal("Правка в календаре", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Title);
    }

    [Fact]
    public async Task Outbound_UpdatesTheNativeResourceConditionallyAndRetainsItsOtherProperties()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "cal07-native-export@example.local", "admin");
        var connection = await CreateConnectionAsync(db, user.Id);
        var calendar = await CreateCalendarAsync(db, connection.Id, "cal-07-native-export", "Тестовый календарь");
        var report = NativeYandexReport(calendar, "Событие с местом", "Описание", "090000")
            .Replace("END:VEVENT", "LOCATION:Конференц-зал\nRRULE:FREQ=WEEKLY\nEND:VEVENT", StringComparison.Ordinal);
        using var handler = new RecordingYandexHandler(reportResponse: report);
        var service = CreateService(db, new FakeHttpClientFactory(handler));
        Assert.Equal(1, (await service.SyncDueConnectionsAsync(1)).ImportedEvents);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        await db.TaskJournalItems.Where(item => item.Id == task.Id)
            .ExecuteUpdateAsync(change => change.SetProperty(item => item.Title, "Название из CRM"));
        db.ChangeTracker.Clear();

        await service.SyncTaskForConnectedUsersAsync(task.Id);
        var write = Assert.Single(handler.Requests, request => request.Method == HttpMethod.Put);
        Assert.Equal($"{calendar.CalendarUrl}native-uid.ics", write.RequestUri!.AbsoluteUri);
        Assert.Equal("\"etag-native-uid\"", Assert.Single(write.Headers.IfMatch).Tag);
        var ics = await write.Content!.ReadAsStringAsync();
        Assert.Contains("SUMMARY:Название из CRM", ics);
        Assert.Contains("LOCATION:Конференц-зал", ics);
        Assert.Contains("RRULE:FREQ=WEEKLY", ics);
        Assert.Contains("DTSTART;TZID=Asia/Novosibirsk:20261209T090000", ics);
    }

    private sealed class NativeLinkSaveFailure : SaveChangesInterceptor
    {
        private bool failed;
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (!failed && eventData.Context!.ChangeTracker.Entries<YandexCalendarTaskLink>().Any(entry =>
                entry.State == EntityState.Modified && entry.Entity.LastCrmHash?.StartsWith("native:", StringComparison.Ordinal) == true))
            {
                failed = true;
                throw new InvalidOperationException("Synthetic persistence failure");
            }
            return new(result);
        }
    }

    private static async Task MakeYandexConnectionDueAsync(PaymentContext db, int connectionId)
    {
        await db.YandexCalendarConnections.Where(connection => connection.Id == connectionId)
            .ExecuteUpdateAsync(update => update.SetProperty(connection => connection.LastIncrementalSyncAt, DateTime.UtcNow.AddHours(-1)));
        db.ChangeTracker.Clear();
    }

    private static string NativeYandexReport(YandexCalendarSyncCalendar calendar, string title, string description, string start)
        => BuildYandexReportResponse(calendar.CalendarUrl, "native-uid", $"""
BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:native-uid
DTSTART;TZID=Asia/Novosibirsk:20261209T{start}
DTEND;TZID=Asia/Novosibirsk:20261209T{(start == "090000" ? "093000" : "110000")}
SUMMARY:{title}
DESCRIPTION:{description}
END:VEVENT
END:VCALENDAR
""");

    private sealed class ConcurrentInboundHandler(string report, Func<CancellationToken, Task> barrier) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.Method.Method == "REPORT")
            {
                await barrier(cancellationToken);
                return new((HttpStatusCode)207) { Content = new StringContent(report) };
            }
            return request.Method.Method switch
            {
                "PROPFIND" => new((HttpStatusCode)207) { Content = new StringContent("") },
                "PROPPATCH" => new(HttpStatusCode.NoContent),
                _ => new(HttpStatusCode.BadRequest),
            };
        }
    }
}
