using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Tasks;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class GoogleCalendarSyncServiceTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task GoogleReview_Rules_EditingAnotherUsersTaskDoesNotGrantCompletion(bool canCompleteOthers)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var owner = await CreateUserAsync(db, "calendar-other-owner@example.test", "member", "Другой сотрудник");
        var task = await db.TaskJournalItems.SingleAsync();
        task.AuthorUserId = task.AssigneeUserId = owner.Id;
        task.AuthorName = task.AssigneeName = owner.FullName;
        var permissions = await db.RolePermissions.Where(row => row.RoleId == sample.User.RoleId).ToListAsync();
        foreach (var row in permissions) row.ViewScope = DataVisibilityScope.All;
        var tasks = permissions.Single(row => row.Section == RolePermissionCatalog.Tasks);
        tasks.CanEditOthers = true;
        tasks.CanCompleteOthers = canCompleteOthers;
        await db.SaveChangesAsync();

        sample.Remote.Current = sample.Edit("Завершено в Google", "\"other-task\"", prefix: "[Готово]");
        if (!canCompleteOthers)
        {
            await AssertGoogleStatusBlockedAsync(sample, "done");
            return;
        }
        var proposal = await sample.ImportAsync();
        Assert.True(await sample.DecideAsync(proposal, true));
        Assert.Equal("done", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Status);
    }

    [Fact]
    public async Task GoogleReview_Rules_CannotCompleteBeforeParticipantApproval()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var reviewer = await CreateUserAsync(db, "calendar-reviewer@example.test", "reviewer", "Согласующий");
        db.TaskJournalParticipants.Add(new TaskJournalParticipant
        {
            TaskJournalItemId = sample.TaskId,
            Role = "approver",
            UserId = reviewer.Id,
            DisplayName = reviewer.FullName,
            ApprovalStatus = "pending",
        });
        await db.SaveChangesAsync();

        sample.Remote.Current = sample.Edit("Завершено в Google", "\"approval-pending\"", prefix: "[Готово]");
        await AssertGoogleStatusBlockedAsync(sample, "done");
        Assert.Equal("pending", (await db.TaskJournalParticipants.AsNoTracking().SingleAsync()).ApprovalStatus);
    }

    [Theory]
    [InlineData("new", "[Отменено]", "cancelled")]
    [InlineData("done", "[В работе]", "inProgress")]
    [InlineData("cancelled", "[Новая]", "new")]
    public async Task GoogleReview_Rules_CancellationAndReopeningRequireCrmWorkflow(string initial, string prefix, string proposed)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        await db.TaskJournalItems.Where(row => row.Id == sample.TaskId)
            .ExecuteUpdateAsync(set => set.SetProperty(row => row.Status, initial));

        sample.Remote.Current = sample.Edit("Изменено в Google", "\"workflow\"", prefix: prefix);
        await AssertGoogleStatusBlockedAsync(sample, proposed);
    }

    private static async Task AssertGoogleStatusBlockedAsync(GoogleReviewSample sample, string proposed)
    {
        var db = sample.Db;
        var original = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var proposal = await sample.ImportAsync();
        Assert.False(proposal.Deleted);
        Assert.Equal(proposed, proposal.Status);
        Assert.Equal(original.Status, proposal.CrmStatus);
        Assert.NotEqual(original.Title, proposal.Title);
        Assert.Equal(sample.Proposed, proposal.StartAt);
        Assert.Equal(90, proposal.DurationMinutes);

        await Assert.ThrowsAsync<CalendarDeadlineRequestException>(() => sample.DecideAsync(proposal, true));
        Assert.Equal("google-review", (await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
        Assert.Equal(proposal, Assert.Single((await sample.StatusAsync()).PendingChanges));
        await AssertUnchangedAsync();

        Assert.True(await sample.DecideAsync(proposal, false));
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
        Assert.Equal("active", (await db.GoogleCalendarTaskLinks.AsNoTracking().SingleAsync()).SyncStatus);
        await AssertUnchangedAsync();

        async Task AssertUnchangedAsync()
        {
            var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync();
            Assert.Equal(original.Title, stored.Title);
            Assert.Equal(original.Status, stored.Status);
            Assert.Equal(original.DueAt, stored.DueAt);
            Assert.Equal(original.PlannedDurationMinutes, stored.PlannedDurationMinutes);
            Assert.Equal(original.UpdatedAt, stored.UpdatedAt);
            Assert.Empty(await db.TaskJournalDeadlineChangeRequests.ToArrayAsync());
            Assert.Empty(sample.Remote.EventWrites);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task GoogleReview_Rules_RestrictedResizeLeavesWholeProposalPending(bool move)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        sample.Remote.Current = sample.Edit("Переименовано", "\"resize\"", move ? sample.Proposed : sample.DueAt, 90, "[Новая]");
        var proposal = await sample.ImportAsync();

        // The permission may change between fetching the proposal and deciding it.
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictionMode", Value = "selected" },
            new SystemSetting { Key = "tasks.deadlineChangeRestrictedUserIds", Value = $"[{sample.User.Id}]" });
        await db.SaveChangesAsync();

        await Assert.ThrowsAsync<CalendarDeadlineRequestException>(() => sample.DecideAsync(proposal, true));
        db.ChangeTracker.Clear();
        await sample.AssertHeldAsync();
        Assert.Equal(proposal.Id, Assert.Single((await sample.StatusAsync()).PendingChanges).Id);
        Assert.True(await sample.DecideAsync(proposal, false));
        await sample.AssertOriginalAsync();
    }

    [Fact]
    public async Task GoogleReview_Rules_RestrictedStartOnlyStillCreatesOneRequest()
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var reviewer = await CreateUserAsync(db, "google-review-deadline@example.test", "admin");
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "tasks.restrictExecutorDeadlineChanges", Value = "true" },
            new SystemSetting { Key = "tasks.deadlineChangeReviewerUserId", Value = reviewer.Id.ToString() });
        await db.SaveChangesAsync();
        sample.Remote.Current = sample.Edit("Задача CRM", "\"move\"", sample.Proposed, 60, "[Новая]");

        var proposal = await sample.ImportAsync();
        Assert.True(await sample.DecideAsync(proposal, true));
        var request = await db.TaskJournalDeadlineChangeRequests.AsNoTracking().SingleAsync();
        Assert.Equal(sample.Proposed, request.RequestedDueAt);
        Assert.Equal(sample.User.Id, request.RequestedByUserId);
        Assert.Equal(reviewer.Id, request.ReviewerUserId);
        await sample.AssertOriginalAsync();
    }

    [Theory]
    [InlineData(5, 15)]
    [InlineData(479, 479)]
    [InlineData(480, 480)]
    [InlineData(481, 481)]
    [InlineData(1500, 1500)]
    public async Task GoogleReview_Rules_ImportedDurationMatchesPreviewAndSavedDuration(int minutes, int expected)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        sample.Remote.Current = sample.Edit("Задача CRM", "\"duration\"", sample.DueAt, minutes, "[Новая]");

        var proposal = await sample.ImportAsync();
        Assert.Equal(expected, proposal.DurationMinutes);
        await sample.AssertHeldAsync();
        Assert.True(await sample.DecideAsync(proposal, true));
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(expected, task.PlannedDurationMinutes);
        Assert.Equal(sample.DueAt, task.DueAt);
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task GoogleReview_Rules_RenamingLongEventPreservesDuration(bool accept)
    {
        await using var db = await CreateContextAsync();
        var sample = await CreateGoogleReviewAsync(db);
        var original = await db.TaskJournalItems.SingleAsync();
        original.PlannedDurationMinutes = 1500;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        sample.Remote.Current = sample.Edit("Новое название", "\"renamed\"", sample.DueAt, 1500, "[Новая]");

        var proposal = await sample.ImportAsync();
        Assert.Equal(1500, proposal.CrmDurationMinutes);
        Assert.Equal(1500, proposal.DurationMinutes);
        Assert.True(await sample.DecideAsync(proposal, accept));

        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(accept ? "Новое название" : "Задача CRM", saved.Title);
        Assert.Equal(sample.DueAt, saved.DueAt);
        Assert.Equal(1500, saved.PlannedDurationMinutes);
        Assert.Empty((await sample.StatusAsync()).PendingChanges);
    }
}
