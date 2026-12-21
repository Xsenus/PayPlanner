using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.LegalIntegrations.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task CourtMonitoring_NotifiesResponsibleAdminOnceForBackgroundEventsOnly(bool scheduled, bool failed)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedCourtSearchAsync(db);
        var restricted = await CreateUserAsync(db, "restricted@synthetic.local", "Нет доступа к делам");
        await ChangeCourtSearchAccessAsync(db, restricted, item.Id, "view");
        user.Role!.Name = "admin";
        item.Client!.ResponsibleUserId = restricted.Id;
        item.CourtUrl = "https://test.sudrf.ru/card";
        await db.SaveChangesAsync();
        var hearingAt = new DateTime(2099, 1, 21, 10, 0, 0);
        ISudrfCourtSyncService provider = failed ? new ThrowingSudrfCourtSyncService("Источник недоступен")
            : new FixedSudrfCourtSyncService(new SudrfCourtCaseData
            {
                SourceUrl = item.CourtUrl,
                CaseNumber = item.CourtCaseNumber,
                CourtName = item.CourtName,
                // The parser derives NextHearingAt from the dated movement.
                NextHearingAt = hearingAt,
                MovementEvents =
                [
                    new() { Title = "Судебное заседание", ScheduledAt = hearingAt, SourceSummary = "Назначено заседание" },
                ]
            });
        var controller = CreateController(db, user, sudrfCourtSyncService: provider, notificationService: CreateNotificationService(db));
        if (scheduled)
            controller.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity(controller.User.Claims, "CourtSyncScheduler"));
        var type = failed ? UserNotificationTypes.CourtSyncFailed : UserNotificationTypes.CourtHearing;
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var result = await controller.RunCourtSync(item.Id, null, default);
            var outcome = Assert.IsType<CasesV2Controller.ClientCaseCourtSyncRunDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
            Assert.Equal(user.Id, outcome.CheckedByUserId);
            Assert.Equal(failed ? "external-sync-error" : "external-sync-completed", outcome.Status);
            Assert.Equal(!failed && attempt == 0 ? 1 : 0, outcome.CreatedCourtEvents);
            var notifications = await db.UserNotifications.Where(row => row.Type == type).ToListAsync();
            if (scheduled) Assert.Equal(user.Id, Assert.Single(notifications).RecipientUserId);
            else Assert.Empty(notifications);
        }
    }

    [Theory]
    [InlineData("inactive", typeof(UnauthorizedResult))]
    [InlineData("unapproved", typeof(UnauthorizedResult))]
    [InlineData("session", typeof(UnauthorizedResult))]
    [InlineData("view", typeof(ForbidResult))]
    [InlineData("hidden", typeof(NotFoundResult))]
    [InlineData("owner", typeof(NotFoundResult))]
    [InlineData("deleted", typeof(NotFoundResult))]
    public async Task CourtMonitoringStatus_RejectsMissingOrRevokedAccess(string mode, Type denial)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedCourtSearchAsync(db);
        var controller = CreateController(db, user, includeAdminRoleClaim: true);
        await ChangeCourtSearchAccessAsync(db, user, item.Id, mode);
        Assert.IsType(denial, (await controller.GetCourtMonitoringStatus(item.Id, default)).Result);
    }

    [Fact]
    public async Task CourtMonitoringStatus_ShowsOnlyOwnInAppNoticesAndTrueCheckDates()
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedCourtSearchAsync(db);
        var other = await CreateUserAsync(db, "other@synthetic.local", "Сотрудник");
        item.CourtUrl = "https://test.sudrf.ru/card";
        item.CourtSyncLastAttemptAt = new DateTime(2026, 10, 12, 1, 0, 0, DateTimeKind.Utc);
        item.CourtSyncLastSuccessAt = item.CourtSyncLastAttemptAt.Value.AddDays(-4);
        item.CourtSyncFailureStartedAt = item.CourtSyncLastAttemptAt.Value.AddDays(-3);
        item.CourtSyncLastError = "private failure details";
        db.UserNotifications.AddRange(
            CourtNotice(item.Id, user.Id, UserNotificationTypes.CourtSyncFailed),
            CourtNotice(item.Id, user.Id, UserNotificationTypes.CourtHearing),
            CourtNotice(item.Id, other.Id, UserNotificationTypes.CourtHearing),
            CourtNotice(item.Id, user.Id, UserNotificationTypes.SystemAdminWarning),
            CourtNotice(item.Id, user.Id, UserNotificationTypes.CourtHearing, old: true),
            CourtNotice(item.Id, user.Id, UserNotificationTypes.CourtHearing, deleted: true),
            CourtNotice(item.Id + 1, user.Id, UserNotificationTypes.CourtSyncFailed));
        await db.SaveChangesAsync();
        await ChangeCourtSearchAccessAsync(db, user, item.Id, "permission");
        var controller = CreateController(db, user, includeAdminRoleClaim: true, sudrfCourtSyncService: new FixedSudrfCourtSyncService(new()));
        var result = await controller.GetCourtMonitoringStatus(item.Id, default);
        var status = Assert.IsType<CasesV2Controller.CourtMonitoringStatusDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.True(status.MonitoringEnabled);
        Assert.False(status.CanManage);
        Assert.Equal("ready", status.SourceState);
        Assert.Equal(2, status.MyNotifications24Hours);
        Assert.Equal(1, status.MyErrorNotifications24Hours);
        Assert.True(status.HasError);
        Assert.Equal(item.CourtSyncLastAttemptAt, status.LastAttemptAt);
        Assert.Equal(item.CourtSyncLastSuccessAt, status.LastSuccessAt);
        Assert.DoesNotContain("private", JsonSerializer.Serialize(status));
        var overview = await controller.GetCourtSchedulerOverview(default);
        Assert.Null(Assert.IsType<CasesV2Controller.CourtSchedulerOverviewDto>(Assert.IsType<OkObjectResult>(overview.Result).Value).Totals);
    }

    [Theory]
    [InlineData(false, true, true, "background-off")]
    [InlineData(true, false, true, "disabled")]
    [InlineData(true, true, false, "feature-off")]
    [InlineData(true, true, true, "unavailable")]
    public async Task CourtMonitoringStatus_DoesNotTreatWorkerWakeupAsCourtSuccess(
        bool background, bool enabled, bool feature, string state)
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedCourtSearchAsync(db);
        item.CourtUrl = "https://test.sudrf.ru/card";
        user.Role!.Name = "admin";
        var now = DateTime.UtcNow;
        db.SystemSettings.AddRange(
            new SystemSetting
            {
                Key = "system.jobs.court-sync.lastRun",
                Value = JsonSerializer.Serialize(new SystemJobRunState
                {
                    JobKey = SystemJobKeys.CourtSync,
                    Status = "success",
                    LastSuccessAt = now,
                    FinishedAt = now,
                    ProcessedCount = 0
                })
            },
            new SystemSetting { Key = ClientCaseCourtSyncSchedulerService.EnabledSettingKey, Value = enabled.ToString() },
            new SystemSetting { Key = ClientCaseCourtSyncSchedulerService.BatchSizeSettingKey, Value = "9" },
            new SystemSetting { Key = ClientCaseCourtSyncSchedulerService.IntervalMinutesSettingKey, Value = "31" });
        await db.SaveChangesAsync();
        var flags = new MonitoringFeatureFlags(feature);
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["BackgroundServices:Enabled"] = background.ToString(),
            ["LegalIntegrations:CourtSyncScheduler:Enabled"] = (!enabled).ToString()
        }).Build();
        var controller = CreateController(db, user, sudrfCourtSyncService: new FixedSudrfCourtSyncService(new()),
            featureFlags: flags, configuration: config);
        var result = await controller.GetCourtMonitoringStatus(item.Id, default);
        var status = Assert.IsType<CasesV2Controller.CourtMonitoringStatusDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.True(status.CanManage);
        Assert.True(status.MonitoringEnabled);
        Assert.Null(status.LastSuccessAt);
        Assert.Null(status.LastAttemptAt);
        Assert.Equal(state, status.Scheduler.State);
        Assert.Null(status.Scheduler.NextBatchAt);
        Assert.Equal(9, status.Scheduler.BatchSize);
        Assert.Equal(31, status.Scheduler.IntervalMinutes);
    }

    [Fact]
    public async Task CourtMonitoringOverview_AdminSeesActiveFailuresAndRealNotificationCounts()
    {
        await using var db = await CreateContextAsync();
        var (user, item) = await SeedCourtSearchAsync(db);
        user.Role!.Name = "admin";
        item.CourtSyncLastError = "private failure details";
        item.CourtSyncFailureStartedAt = DateTime.UtcNow.AddHours(-25);
        db.ClientCases.Add(new ClientCase
        {
            Title = "На паузе",
            ClientId = item.ClientId,
            CourtUrl = item.CourtUrl,
            CourtSyncMonitoringEnabled = false,
            CourtSyncLastError = item.CourtSyncLastError,
            CourtSyncFailureStartedAt = item.CourtSyncFailureStartedAt
        });
        db.UserNotifications.AddRange(CourtNotice(item.Id, user.Id, UserNotificationTypes.CourtSyncFailed),
            CourtNotice(item.Id, user.Id, UserNotificationTypes.CourtHearing));
        db.CaseCourtNotificationOutboxes.AddRange(
            new CaseCourtNotificationOutbox { ClientCaseId = item.Id, Kind = "event", EventKey = "ready" },
            new CaseCourtNotificationOutbox { ClientCaseId = item.Id, Kind = "event", EventKey = "blocked", BlockedAt = DateTime.UtcNow },
            new CaseCourtNotificationOutbox { ClientCaseId = item.Id, Kind = "journal", EventKey = "journal" },
            new CaseCourtNotificationOutbox { ClientCaseId = item.Id, Kind = "event", EventKey = "complete", CompletedAt = DateTime.UtcNow });
        await db.SaveChangesAsync();

        var result = await CreateController(db, user).GetCourtSchedulerOverview(default);
        var overview = Assert.IsType<CasesV2Controller.CourtSchedulerOverviewDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        var totals = Assert.IsType<CasesV2Controller.CourtMonitoringTotalsDto>(overview.Totals);
        Assert.Equal(1, totals.MonitoringEnabled);
        Assert.Equal(1, totals.Paused);
        Assert.Equal(1, totals.SourceErrors);
        Assert.Equal(1, totals.Stalled);
        Assert.Equal(2, totals.Notifications24Hours);
        Assert.Equal(1, totals.ErrorNotifications24Hours);
        Assert.Equal(1, totals.PendingNotifications);
        Assert.Equal(1, totals.BlockedNotifications);
        Assert.Null(totals.LastBatch);
    }

    private static UserNotification CourtNotice(int id, int recipient, string type, bool old = false, bool deleted = false)
        => new()
        {
            RecipientUserId = recipient,
            ObjectType = "case",
            ObjectId = id,
            EventKey = Guid.NewGuid().ToString("N"),
            Type = type,
            BodyPreview = "private message",
            CreatedAt = DateTime.UtcNow.AddHours(old ? -48 : -1),
            DeletedAt = deleted ? DateTime.UtcNow : null
        };

    private sealed class MonitoringFeatureFlags(bool enabled) : IOptionsMonitor<AppFeatureFlagsOptions>
    {
        public AppFeatureFlagsOptions CurrentValue { get; } = new() { Legal = new() { ExternalCourtSync = enabled } };
        public AppFeatureFlagsOptions Get(string? name) => CurrentValue;
        public IDisposable? OnChange(Action<AppFeatureFlagsOptions, string?> listener) => null;
    }
}
