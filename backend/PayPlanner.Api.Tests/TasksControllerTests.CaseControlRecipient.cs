using System.Globalization;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private static async Task<TaskJournalItem> SeedRecipientControlAsync(
        PaymentContext db, int clientId, int responsibleId, int? assigneeId, DateTime checkAt, bool legacy = false)
    {
        var clientCase = await CreateCaseAsync(db, clientId, "Проверка исполнителя");
        clientCase.ResponsibleUserId = responsibleId;
        clientCase.CreatedAt = checkAt.AddDays(-40);
        var task = await CreateTaskAsync(db, responsibleId, clientId, assigneeId,
            clientCaseId: clientCase.Id, createdAt: checkAt.AddDays(-2), tagsJson: "[\"автоконтроль\"]");
        task.Type = "control";
        task.Priority = "normal";
        if (!legacy)
        {
            task.InactivityControlCycleNumber = 1;
            task.InactivityControlNextCheckAt = checkAt;
        }
        await db.SaveChangesAsync();
        return task;
    }

    [Theory]
    [InlineData("inactive")]
    [InlineData("unapproved")]
    [InlineData("vacation")]
    [InlineData("legacy-vacation")]
    [InlineData("missing")]
    [InlineData("responsible-vacation")]
    [InlineData("paused")]
    [InlineData("disabled")]
    public async Task CaseControlRecipient_SkipsUnavailableRepeatBeforeLimitAndKeepsAssignedFallback(string reason)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateAdminUserAsync(db, "case-owner@example.test", "Ответственный за дело");
        var assigned = await CreateAdminUserAsync(db, "case-assigned@example.test", "Исполнитель контроля");
        var previous = await CreateAdminUserAsync(db, "case-previous@example.test", "Неактивный ответственный");
        var substitute = await CreateAdminUserAsync(db, "case-substitute@example.test", "Резервный исполнитель");
        var client = await CreateClientAsync(db, "Клиент");
        var now = DateTime.UtcNow;
        var first = await SeedRecipientControlAsync(db, client.Id, owner.Id, reason == "missing" ? null : assigned.Id,
            now.AddHours(-6), legacy: reason == "legacy-vacation");
        var second = await SeedRecipientControlAsync(db, client.Id, previous.Id, substitute.Id, now.AddHours(-1));
        previous.IsActive = false;
        if (reason == "inactive") assigned.IsActive = false;
        if (reason == "unapproved") assigned.IsApproved = false;
        if (reason is "vacation" or "legacy-vacation") await SetVacationAsync(db, assigned.Id, now.AddDays(4));
        if (reason == "responsible-vacation") await SetVacationAsync(db, owner.Id, now.AddDays(4));
        if (reason == "paused") first.ClientCase!.Status = ClientCaseStatus.OnHold;
        if (reason == "disabled") first.ClientCase!.InactivityRemindersEnabled = false;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == first.Id);
        var notifications = new RecordingNotificationService();
        var (scheduler, provider) = CreateAutomationScheduler(db, new Dictionary<string, string?>
        {
            ["TaskJournal:Automation:Enabled"] = "true",
            ["TaskJournal:Automation:Limit"] = "1",
            ["TaskJournal:Automation:DefaultAssigneeUserId"] = substitute.Id.ToString(CultureInfo.InvariantCulture),
            ["TaskJournal:Automation:EscalationUserId"] = substitute.Id.ToString(CultureInfo.InvariantCulture),
        }, notifications);
        using var services = provider;

        var run = await scheduler.RunOnceAsync(default);
        Assert.Null(run.Error);
        Assert.Equal(0, run.CreatedCount);
        Assert.Equal(1, run.EscalatedCount);
        Assert.Empty(notifications.CaseInactivityControls);
        Assert.Equal(second.Id, Assert.Single(notifications.ChangedTasks).TaskId);
        var tasks = await db.TaskJournalItems.AsNoTracking().Include(item => item.Comments)
            .Include(item => item.Participants).AsSplitQuery().ToDictionaryAsync(item => item.Id);
        var skipped = tasks[first.Id];
        Assert.Equal(before.AssigneeUserId, skipped.AssigneeUserId);
        Assert.Equal(before.InactivityControlCycleNumber, skipped.InactivityControlCycleNumber);
        Assert.Equal(before.InactivityControlNextCheckAt, skipped.InactivityControlNextCheckAt);
        Assert.Equal(before.UpdatedAt, skipped.UpdatedAt);
        Assert.Equal(before.Priority, skipped.Priority);
        Assert.Empty(skipped.Comments);
        Assert.Empty(skipped.Participants);
        var processed = tasks[second.Id];
        Assert.Equal(substitute.Id, processed.AssigneeUserId);
        Assert.Equal(2, processed.InactivityControlCycleNumber);
        Assert.Equal(processed.CreatedAt.AddDays(4), processed.InactivityControlNextCheckAt);
        Assert.Single(processed.Comments, row => row.MetadataJson.Contains("caseInactivityControlEscalation"));
    }

    [Theory]
    [InlineData(4, true)]
    [InlineData(37, false)]
    public async Task CaseControlRecipient_ReturnFromVacationRespectsRecoveryWindow(int hoursOverdue, bool timely)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateAdminUserAsync(db, "case-current@example.test", "Ответственный за дело");
        var assigned = await CreateAdminUserAsync(db, "case-vacation@example.test", "Исполнитель контроля");
        var client = await CreateClientAsync(db, "Клиент");
        var now = DateTime.UtcNow;
        var due = now.AddHours(-hoursOverdue);
        var task = await SeedRecipientControlAsync(db, client.Id, owner.Id, assigned.Id, due);
        await SetVacationAsync(db, assigned.Id, now.AddDays(2));
        db.ChangeTracker.Clear();
        var notifications = new RecordingNotificationService();
        var (scheduler, provider) = CreateAutomationScheduler(db, new Dictionary<string, string?>
        {
            ["TaskJournal:Automation:Enabled"] = "true",
            ["TaskJournal:Automation:Limit"] = "1",
        }, notifications);
        using var services = provider;
        var paused = await scheduler.RunOnceAsync(default);
        Assert.Null(paused.Error);
        Assert.Equal(0, paused.CreatedCount + paused.EscalatedCount);
        var unchanged = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(1, unchanged.InactivityControlCycleNumber);
        Assert.Equal(due, unchanged.InactivityControlNextCheckAt);
        Assert.Empty(notifications.ChangedTasks);

        var setting = await db.UserSettings.SingleAsync(item =>
            item.UserId == assigned.Id && item.Key == UserNotificationDoNotDisturbSettings.SettingKey);
        var snapshot = UserNotificationDoNotDisturbSettings.Parse(setting.Value);
        setting.Value = UserNotificationDoNotDisturbSettings.Serialize(snapshot with
        {
            VacationUntil = now.AddDays(-2).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = DateTime.UtcNow;
        var resumed = await scheduler.RunOnceAsync(default);
        var after = DateTime.UtcNow;
        var replay = await scheduler.RunOnceAsync(default);
        Assert.Null(resumed.Error);
        Assert.Null(replay.Error);
        Assert.Equal(0, resumed.CreatedCount + replay.CreatedCount + replay.EscalatedCount);
        Assert.Equal(timely ? 1 : 0, resumed.EscalatedCount);
        var stored = await db.TaskJournalItems.AsNoTracking().Include(item => item.Comments).SingleAsync();
        Assert.Equal(task.Id, stored.Id);
        Assert.Equal(assigned.Id, stored.AssigneeUserId);
        if (timely)
        {
            Assert.Equal(2, stored.InactivityControlCycleNumber);
            Assert.Equal(stored.CreatedAt.AddDays(4), stored.InactivityControlNextCheckAt);
            Assert.Equal(task.Id, Assert.Single(notifications.ChangedTasks).TaskId);
            Assert.Single(stored.Comments);
        }
        else
        {
            Assert.Equal(1, stored.InactivityControlCycleNumber);
            Assert.InRange(stored.InactivityControlNextCheckAt!.Value, before.AddDays(2), after.AddDays(2));
            Assert.Empty(notifications.ChangedTasks);
            Assert.Empty(stored.Comments);
        }
    }
}
