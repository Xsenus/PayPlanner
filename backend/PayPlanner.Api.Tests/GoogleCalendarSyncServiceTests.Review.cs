using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task GoogleReview_EditWaitsForDecisionAndReplaysOnce(bool accept)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        Assert.False(proposal.Deleted);
        Assert.Equal(sample.TaskId, proposal.TaskId);
        Assert.Equal("Задача CRM", proposal.CrmTitle);
        Assert.Equal("Новое название", proposal.Title);
        Assert.Equal("new", proposal.CrmStatus);
        Assert.Equal("inProgress", proposal.Status);
        Assert.Equal(sample.DueAt, proposal.CrmStartAt);
        Assert.Equal(sample.Proposed, proposal.StartAt);
        Assert.Equal(60, proposal.CrmDurationMinutes);
        Assert.Equal(90, proposal.DurationMinutes);
        Assert.Equal(proposal.Id, (await sample.ImportAsync()).Id);
        await sample.Service.SyncTaskForConnectedUsersAsync(sample.TaskId);
        await sample.AssertHeldAsync();

        var reads = sample.Remote.EventReads;
        Assert.True(await sample.DecideAsync(proposal, accept));
        Assert.Equal(reads + 1, sample.Remote.EventReads);
        var decided = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(sample.TaskId, decided.Id);
        Assert.Equal(accept ? "Новое название" : "Задача CRM", decided.Title);
        Assert.Equal(accept ? "inProgress" : "new", decided.Status);
        Assert.Equal(accept ? sample.Proposed : sample.DueAt, decided.DueAt);
        Assert.Equal(accept ? 90 : 60, decided.PlannedDurationMinutes);
        Assert.True(await sample.DecideAsync(proposal, accept));
        Assert.False(await sample.DecideAsync(proposal, !accept));
        Assert.Equal(reads + 1, sample.Remote.EventReads);
        Assert.Equal(decided.UpdatedAt, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).UpdatedAt);
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        Assert.Empty(sample.Remote.EventWrites);

        await sample.SyncAsync();
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        var link = await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync();
        Assert.Equal("active", link.SyncStatus);
        Assert.Equal("event-1", link.GoogleEventId);
        if (!accept) await sample.AssertRestoredAsync(HttpMethod.Put);
    }

    [Fact]
    public async Task GoogleReview_Replay_OldRejectedVersionAfterRestoreDoesNotReopenProposal()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        Assert.True(await sample.DecideAsync(proposal, false));
        await sample.SyncAsync();
        await sample.AssertRestoredAsync(HttpMethod.Put);
        var restored = await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync();

        // The next delta repeats the old event. A direct GET would see the restored version.
        sample.Remote.DirectRead = sample.Edit("Задача CRM", restored.GoogleEtag!, sample.DueAt, 60, "[Новая]");
        await sample.SyncAsync();

        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        Assert.Equal("active", (await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
        await sample.AssertOriginalAsync();
        await sample.AssertRestoredAsync(HttpMethod.Put);
    }

    [Fact]
    public async Task GoogleReview_Replay_SameValuesWithFreshEtagBeforeRestoreNeedANewDecision()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var rejected = await sample.ImportAsync();
        Assert.True(await sample.DecideAsync(rejected, false));
        sample.Remote.Current = sample.Edit("Новое название", "\"fresh-edit\"");

        var replacement = await sample.ImportAsync();
        Assert.NotEqual(rejected.Id, replacement.Id);
        Assert.Equal(rejected.Title, replacement.Title);
        Assert.Equal(rejected.StartAt, replacement.StartAt);
        await sample.AssertHeldAsync();
        Assert.True(await sample.DecideAsync(replacement, true));
        Assert.Equal(sample.Proposed, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).DueAt);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task GoogleReview_Replay_AdminCrmWinsRevokesPendingDecisionBeforeOrDuringRead(bool duringRead)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        var reads = sample.Remote.EventReads;
        async Task EnforceCrmAsync(CancellationToken ct)
        {
            var policy = JsonSerializer.Serialize(new CalendarSyncSettingsDto
            {
                GoogleCalendarSyncEnabled = true,
                UserControlMode = "adminManaged",
                ConflictResolutionMode = "crmWins",
                SyncMode = "hybrid",
            });
            var changed = await db.SystemSettings.Where(row => row.Key == "calendarSync.settings")
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.Value, policy), ct);
            Assert.Equal(1, changed);
        }
        if (duringRead) sample.Remote.OnRead = EnforceCrmAsync;
        else await EnforceCrmAsync(default);

        await Assert.ThrowsAsync<KeyNotFoundException>(() => sample.DecideAsync(proposal, true));
        Assert.Equal(reads + (duringRead ? 1 : 0), sample.Remote.EventReads);
        sample.Remote.OnRead = null;
        var status = await sample.StatusAsync();
        Assert.Equal("crmWins", status.Connection!.ConflictResolutionMode);
        Assert.Empty(status.PendingChanges);
        await sample.AssertOriginalAsync();
        Assert.Empty(sample.Remote.EventWrites);

        // Force a full background read without requiring the owner to change admin-managed settings.
        await db.GoogleCalendarSyncCalendars.Where(row => row.ConnectionId == sample.ConnectionId)
            .ExecuteUpdateAsync(set => set.SetProperty(row => row.SyncToken, (string?)null));
        await sample.SyncAsync();
        await sample.AssertOriginalAsync();
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        Assert.Equal("active", (await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
        Assert.False(await db.GoogleCalendarSyncLogs.AnyAsync(row => row.Id == proposal.Id && row.Status == "pending"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task GoogleReview_DeletedEventWithoutPrivateFieldsPreservesTaskAndHonorsDecision(bool accept)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        sample.Remote.Current = new { id = "event-1", status = "cancelled", etag = "\"removed\"" };
        var proposal = await sample.ImportAsync();
        Assert.True(proposal.Deleted);
        Assert.Equal(proposal.Id, (await sample.ImportAsync()).Id);
        await sample.AssertHeldAsync();

        var reads = sample.Remote.EventReads;
        Assert.True(await sample.DecideAsync(proposal, accept));
        Assert.True(await sample.DecideAsync(proposal, accept));
        Assert.Equal(reads + 1, sample.Remote.EventReads);
        Assert.Empty(sample.Remote.EventWrites);
        await sample.SyncAsync();
        await sample.Service.SyncTaskForConnectedUsersAsync(sample.TaskId);
        await sample.AssertOriginalAsync();
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        var link = await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync();
        Assert.Equal(accept ? "google-detached" : "active", link.SyncStatus);
        if (accept) Assert.Empty(sample.Remote.EventWrites);
        else await sample.AssertRestoredAsync(HttpMethod.Post);
    }

    [Theory]
    [InlineData("title")]
    [InlineData("status")]
    [InlineData("duration")]
    [InlineData("start")]
    [InlineData("etagOnly")]
    public async Task GoogleReview_QueuesEachMaterialChangeButNotAnEcho(string field)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        sample.Remote.Current = sample.Edit(field == "title" ? "Новое название" : "Задача CRM", "\"other\"",
            field == "start" ? sample.Proposed : sample.DueAt,
            field == "duration" ? 90 : 60,
            field == "status" ? "[В работе]" : "[Новая]");

        await sample.SyncAsync();
        var status = await sample.StatusAsync();
        if (field == "etagOnly")
        {
            Assert.Empty(status.PendingChanges);
            await sample.AssertOriginalAsync();
            return;
        }

        var change = Assert.Single(status.PendingChanges);
        Assert.False(change.Deleted);
        Assert.Equal(sample.TaskId, change.TaskId);
        await sample.AssertHeldAsync();
    }

    [Fact]
    public async Task GoogleReview_RequiresCurrentVersionsOfBothEventAndCrmTask()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var first = await sample.ImportAsync();
        sample.Remote.Current = sample.Edit("Новая версия Google", "\"newer\"");
        var reads = sample.Remote.EventReads;
        Assert.False(await sample.DecideAsync(first, true));
        Assert.Equal(reads + 1, sample.Remote.EventReads);
        var replacement = Assert.Single((await sample.StatusAsync()).PendingChanges);
        Assert.NotEqual(first.Id, replacement.Id);
        Assert.Equal("Новая версия Google", replacement.Title);
        await sample.AssertHeldAsync();

        await db.TaskJournalItems.Where(task => task.Id == sample.TaskId).ExecuteUpdateAsync(set => set
            .SetProperty(task => task.UpdatedAt, replacement.CrmVersion.AddSeconds(2))
            .SetProperty(task => task.Title, "Промежуточное изменение CRM"));
        Assert.False(await sample.DecideAsync(replacement, true));
        Assert.Equal("Промежуточное изменение CRM", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Title);
        Assert.Empty(sample.Remote.EventWrites);
        var fresh = Assert.Single((await sample.StatusAsync()).PendingChanges);
        Assert.NotEqual(replacement.CrmVersion, fresh.CrmVersion);
        Assert.Equal("Промежуточное изменение CRM", fresh.CrmTitle);
        Assert.True(await sample.DecideAsync(fresh, true));
        Assert.Equal("Новая версия Google", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Title);
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
    }

    [Theory]
    [InlineData(RolePermissionCatalog.Tasks, false)]
    [InlineData(RolePermissionCatalog.Calendar, false)]
    [InlineData(RolePermissionCatalog.Tasks, true)]
    [InlineData(RolePermissionCatalog.Calendar, true)]
    public async Task GoogleReview_EditRightRevokedBeforeOrDuringEventReadStopsDecision(string section, bool duringRead)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        var reads = sample.Remote.EventReads;
        async Task RevokeAsync(CancellationToken ct)
        {
            var changed = await db.RolePermissions.Where(row => row.RoleId == sample.User.RoleId && row.Section == section)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.CanEdit, false), ct);
            Assert.Equal(1, changed);
        }
        if (duringRead) sample.Remote.OnRead = RevokeAsync;
        else await RevokeAsync(default);

        await Assert.ThrowsAsync<KeyNotFoundException>(() => sample.DecideAsync(proposal, true));
        Assert.Equal(reads + (duringRead ? 1 : 0), sample.Remote.EventReads);
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        await sample.AssertHeldAsync();
    }

    [Fact]
    public async Task GoogleReview_OtherConnectionCannotSeeOrDecideEvenWhenItsOwnerIsAdmin()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        var other = await CreateUserAsync(db, "google-review-other@example.test", "admin");
        var connection = await CreateConnectionAsync(db, other.Id);
        connection.GoogleUserId = "other-google-user";
        connection.ConflictResolutionMode = "manualConfirmation";
        await db.SaveChangesAsync();
        var reads = sample.Remote.EventReads;

        var foreignStatus = await sample.Service.GetStatusAsync(other.Id, CreateHttpRequest(other.Id, "admin"));
        Assert.Empty(foreignStatus.PendingChanges);
        await Assert.ThrowsAsync<KeyNotFoundException>(() => sample.Service.ResolvePendingChangeAsync(
            other.Id, proposal.Id, true, proposal.CrmVersion, default));
        Assert.Equal(reads, sample.Remote.EventReads);
        Assert.Equal(proposal.Id, Assert.Single((await sample.StatusAsync()).PendingChanges).Id);
        await sample.AssertHeldAsync();
    }

    [Fact]
    public async Task GoogleReview_CannotTreatAnUnavailableEventAsConfirmation()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var proposal = await sample.ImportAsync();
        sample.Remote.DenyRead = true;
        await Assert.ThrowsAnyAsync<InvalidOperationException>(() => sample.DecideAsync(proposal, true));
        Assert.Equal(proposal.Id, Assert.Single((await sample.StatusAsync()).PendingChanges).Id);
        await sample.AssertHeldAsync();
        sample.Remote.DenyRead = false;
        Assert.True(await sample.DecideAsync(proposal, true));
    }

    [Fact]
    public async Task GoogleReview_AdminManualPolicyAppliesToExistingLatestWinsConnection()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db, "latestWins");
        var setting = await db.SystemSettings.SingleAsync(row => row.Key == "calendarSync.settings");
        setting.Value = JsonSerializer.Serialize(new CalendarSyncSettingsDto
        {
            GoogleCalendarSyncEnabled = true,
            UserControlMode = "adminManaged",
            ConflictResolutionMode = "manualConfirmation",
            SyncMode = "hybrid",
        });
        await db.SaveChangesAsync();

        var proposal = await sample.ImportAsync();
        await sample.AssertHeldAsync();
        Assert.Equal("manualConfirmation", (await sample.StatusAsync()).Connection!.ConflictResolutionMode);
        Assert.True(await sample.DecideAsync(proposal, true));
    }

    [Fact]
    public async Task GoogleReview_PersonalSettingsAcceptExplicitManualMode()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db, "latestWins");
        var status = await sample.Service.UpdateSettingsAsync(sample.User.Id,
            new UpdateGoogleCalendarSettingsRequest { ConflictResolutionMode = "manualConfirmation" },
            CreateHttpRequest(sample.User.Id));
        Assert.Equal("manualConfirmation", status.Connection!.ConflictResolutionMode);
        await sample.ImportAsync();
        await sample.AssertHeldAsync();
    }

    [Theory]
    [InlineData("latestWins", true)]
    [InlineData("googleWins", true)]
    [InlineData("crmWins", false)]
    public async Task GoogleReview_OtherPersonalModesKeepExistingBehavior(string mode, bool apply)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db, mode);
        await sample.SyncAsync();
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(apply ? "Новое название" : "Задача CRM", task.Title);
        Assert.Equal(apply ? sample.Proposed : sample.DueAt, task.DueAt);
    }

    private const string ReviewCalendarId = "calendar-review";

    private static async Task<GoogleReviewSample> CreateGoogleReviewAsync(PaymentContext db, string mode = "manualConfirmation",
        IExternalCalendarSyncCoordinator? coordinator = null)
    {
        await EnableGoogleSettingsAsync(db);
        var user = await CreateUserAsync(db, "google-review@example.test", "google-review-owner");
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Calendar, CanView = true, CanEdit = true },
            new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Tasks, CanView = true, CanEdit = true });
        var connection = await CreateConnectionAsync(db, user.Id);
        connection.ConflictResolutionMode = mode;
        var calendar = await CreateCalendarAsync(db, connection.Id, ReviewCalendarId, "Личный календарь");
        var dueAt = DateTime.UtcNow.Date.AddDays(3).AddHours(9);
        var task = await CreateTaskAsync(db, user.Id, "Задача CRM", dueAt: dueAt);
        task.AuthorUserId = user.Id;
        task.AuthorName = user.FullName;
        db.GoogleCalendarTaskLinks.Add(new GoogleCalendarTaskLink
        {
            ConnectionId = connection.Id,
            TaskJournalItemId = task.Id,
            CalendarSyncCalendarId = calendar.Id,
            GoogleCalendarId = calendar.GoogleCalendarId,
            GoogleEventId = "event-1",
            GoogleEtag = "\"original\"",
            LastGoogleHash = "before-google-edit",
            LastCrmHash = "before-crm-edit",
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var remote = new GoogleReviewHandler();
        var service = CreateService(db, new FakeHttpClientFactory(remote), coordinator);
        var sample = new GoogleReviewSample(db, service, remote, user, task.Id, connection.Id, dueAt);
        remote.Current = sample.Edit("Новое название", "\"changed\"");
        return sample;
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    [InlineData(false, true)]
    public async Task GoogleReview_PropagatesOnlyCommittedEditsOnce(bool accept, bool deleted)
    {
        await using var db = await CreateContextAsync();
        var coordinator = new ReviewCoordinator(db);
        var sample = await CreateGoogleReviewAsync(db, coordinator: coordinator);
        if (deleted)
            sample.Remote.Current = new { id = "event-1", status = "cancelled", etag = "\"removed\"" };

        var proposal = await sample.ImportAsync();
        Assert.Empty(coordinator.Calls);
        Assert.True(await sample.DecideAsync(proposal, accept));
        Assert.True(await sample.DecideAsync(proposal, accept));

        if (accept && !deleted)
        {
            var call = Assert.Single(coordinator.Calls);
            Assert.Equal(sample.TaskId, call.TaskId);
            Assert.Equal(ExternalCalendarSyncCoordinator.GoogleProvider, call.Source);
            Assert.Equal("Новое название", call.Title);
        }
        else Assert.Empty(coordinator.Calls);
    }

    private sealed class ReviewCoordinator(PaymentContext db) : IExternalCalendarSyncCoordinator
    {
        public List<(int TaskId, string Source, string Title)> Calls { get; } = [];

        public async Task SyncTaskForConnectedUsersAsync(int taskId, string sourceProvider, CancellationToken cancellationToken)
        {
            Assert.Null(db.Database.CurrentTransaction);
            var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == taskId, cancellationToken);
            Calls.Add((taskId, sourceProvider, saved.Title));
        }

        public Task DeleteTaskForConnectedUsersAsync(int taskId, string sourceProvider, CancellationToken cancellationToken)
            => throw new NotSupportedException();

        public Task CleanupDeletedUserAsync(int userId, int actorUserId, CancellationToken cancellationToken)
            => throw new NotSupportedException();

        public Task HandleUserAccessRevokedAsync(int userId, int actorUserId, CancellationToken cancellationToken)
            => throw new NotSupportedException();
    }

    private sealed record GoogleReviewSample(PaymentContext Db, GoogleCalendarSyncService Service, GoogleReviewHandler Remote,
        User User, int TaskId, int ConnectionId, DateTime DueAt)
    {
        public DateTime Proposed => DueAt.AddHours(2);

        public object Edit(string title, string etag, DateTime? dueAt = null, int minutes = 90, string prefix = "[В работе]") => new
        {
            id = "event-1",
            etag,
            status = "confirmed",
            summary = $"{prefix} {title}",
            start = new { dateTime = (dueAt ?? Proposed).ToString("O") },
            end = new { dateTime = (dueAt ?? Proposed).AddMinutes(minutes).ToString("O") },
            extendedProperties = new
            {
                @private = new Dictionary<string, string>
                {
                    ["payPlannerTaskId"] = TaskId.ToString(),
                    ["payPlannerConnectionId"] = ConnectionId.ToString(),
                    ["payPlannerHash"] = "before-crm-edit",
                },
            },
        };

        public async Task SyncAsync()
        {
            Db.ChangeTracker.Clear();
            var run = await Service.SyncDueConnectionsAsync(1);
            Assert.Equal(1, run.ProcessedConnections);
            Assert.Equal(0, run.ErrorCount);
        }

        public Task<GoogleCalendarStatusDto> StatusAsync() => Service.GetStatusAsync(User.Id, CreateHttpRequest(User.Id));

        public async Task<GoogleCalendarPendingChangeDto> ImportAsync()
        {
            await SyncAsync();
            var status = await StatusAsync();
            var pending = Assert.Single(status.PendingChanges);
            Assert.DoesNotContain(status.RecentLogs, row => row.Id == pending.Id);
            return pending;
        }

        public Task<bool> DecideAsync(GoogleCalendarPendingChangeDto proposal, bool accept)
        {
            Db.ChangeTracker.Clear();
            return Service.ResolvePendingChangeAsync(User.Id, proposal.Id, accept, proposal.CrmVersion, default);
        }

        public async Task AssertOriginalAsync()
        {
            var task = await Db.TaskJournalItems.AsNoTracking().SingleAsync();
            Assert.Equal(TaskId, task.Id);
            Assert.Equal("Задача CRM", task.Title);
            Assert.Equal("new", task.Status);
            Assert.Equal(DueAt, task.DueAt);
            Assert.Equal(60, task.PlannedDurationMinutes);
        }

        public async Task AssertHeldAsync()
        {
            await AssertOriginalAsync();
            Assert.Equal("google-review", (await Db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
            Assert.Empty(Remote.EventWrites);
            Assert.Empty(await Db.TaskJournalDeadlineChangeRequests.ToArrayAsync());
        }

        public async Task AssertRestoredAsync(HttpMethod method)
        {
            var write = Assert.Single(Remote.EventWrites);
            Assert.Equal(method, write.Method);
            using var body = JsonDocument.Parse(await write.Content!.ReadAsStringAsync());
            Assert.Contains("Задача CRM", body.RootElement.GetProperty("summary").GetString());
            Assert.Equal(DueAt, body.RootElement.GetProperty("start").GetProperty("dateTime").GetDateTimeOffset().UtcDateTime);
        }
    }

    private sealed class GoogleReviewHandler : DelegatingHandler
    {
        public GoogleReviewHandler() : base(new RecordingGoogleHandler(eventCalendarId: ReviewCalendarId)) { }

        private RecordingGoogleHandler Recorder => (RecordingGoogleHandler)InnerHandler!;
        public object Current { set => Recorder.EventItems = [value]; }
        public object? DirectRead { get; set; }
        public int EventReads { get; private set; }
        public bool DenyRead { get; set; }
        public Func<CancellationToken, Task>? OnRead { get; set; }
        public IEnumerable<HttpRequestMessage> EventWrites => Recorder.Requests.Where(request =>
            request.Method != HttpMethod.Get && request.RequestUri!.AbsolutePath.Contains("/events", StringComparison.Ordinal));

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.Method != HttpMethod.Get ||
                request.RequestUri!.AbsolutePath != $"/calendar/v3/calendars/{ReviewCalendarId}/events/event-1")
                return await base.SendAsync(request, cancellationToken);

            EventReads++;
            if (OnRead is not null) await OnRead(cancellationToken);
            if (DenyRead) return new HttpResponseMessage(HttpStatusCode.Forbidden) { Content = JsonContent.Create(new { }) };
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(DirectRead ?? Recorder.EventItems.Single()) };
        }
    }
}
