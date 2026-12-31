using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Theory]
    [InlineData(false, 1499, false)]
    [InlineData(true, 1499, true)]
    [InlineData(true, 1500, false)]
    public async Task GetTasks_CalendarGroup_AccountsForOngoingSecondaryAssigneeBeforePaging(
        bool includeOngoing, int elapsed, bool overlaps)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "calendar@example.test", "Owner");
        var worker = await CreateTaskUserAsync(db, "second@example.test", "Second", canEdit: false);
        var from = new DateTime(2026, 10, 19, 0, 0, 0, DateTimeKind.Utc);
        var to = from.AddDays(7);
        var imported = await CreateTaskAsync(db, actor.Id, null, actor.Id, dueAt: from.AddMinutes(-elapsed));
        imported.PlannedDurationMinutes = 1500;
        imported.Participants.Add(new TaskJournalParticipant { Role = "assignee", UserId = worker.Id, DisplayName = worker.FullName });
        var last = await CreateTaskAsync(db, actor.Id, null, worker.Id, dueAt: to);
        await db.SaveChangesAsync();
        var controller = CreateController(db, new RecordingNotificationService(), actor);

        async Task<PagedResponse<TaskJournalItemDto>> Read(int page) => CalendarGroupPage(
            await controller.GetTasks(null, "active", null, null, from, to, calendarView: true, includeOngoing: includeOngoing,
                page: page, pageSize: 1, sortBy: "dueAt", sortDir: "asc", assigneeUserIds: [worker.Id, worker.Id]));

        var head = await Read(1);
        var tail = await Read(2);
        Assert.Equal(overlaps ? 2 : 1, head.Total);
        Assert.Equal(head.Total, tail.Total);
        Assert.Equal(overlaps ? imported.Id : last.Id, Assert.Single(head.Items).Id);
        if (overlaps) Assert.Equal(last.Id, Assert.Single(tail.Items).Id);
        else Assert.Empty(tail.Items);
    }

    [Fact]
    public async Task GetTasks_CalendarGroup_FiltersBeforeCountingAndPaging_IncludingAdditionalAssigneesOnce()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "group-owner@example.test", "Owner");
        var first = await CreateTaskUserAsync(db, "group-first@example.test", "First", canEdit: false);
        var second = await CreateTaskUserAsync(db, "group-second@example.test", "Second", canEdit: false);
        var from = new DateTime(2026, 10, 19, 0, 0, 0, DateTimeKind.Utc);
        var to = from.AddDays(7).AddSeconds(-1);
        var observerOnly = await CreateTaskAsync(db, actor.Id, null, actor.Id, dueAt: from);
        observerOnly.Participants.Add(new TaskJournalParticipant { UserId = first.Id, Role = "observer", DisplayName = first.FullName });
        await CreateTaskAsync(db, actor.Id, null, second.Id, status: "done", dueAt: from);
        await CreateTaskAsync(db, actor.Id, null, first.Id, dueAt: from.AddSeconds(-1));
        await CreateTaskAsync(db, actor.Id, null, second.Id, dueAt: to.AddSeconds(1));

        var shared = await CreateTaskAsync(db, actor.Id, null, first.Id, dueAt: from);
        shared.Participants.Add(new TaskJournalParticipant { UserId = second.Id, Role = "assignee", DisplayName = second.FullName });
        var middle = await AddPlanningLimitTasksAsync(db, second, 199, task => task.DueAt = from.AddDays(1));
        var additionalOnly = await CreateTaskAsync(db, actor.Id, null, actor.Id, dueAt: to);
        additionalOnly.Participants.Add(new TaskJournalParticipant { UserId = first.Id, Role = "assignee", DisplayName = first.FullName });
        await db.SaveChangesAsync();
        var controller = CreateController(db, new RecordingNotificationService(), actor);

        async Task<PagedResponse<TaskJournalItemDto>> ReadPage(int page) => CalendarGroupPage(
            await controller.GetTasks(null, "active", null, null, from, to, calendarView: true,
                page: page, pageSize: 200, sortBy: "dueAt", sortDir: "asc", assigneeUserIds: [first.Id, second.Id, first.Id]));

        var head = await ReadPage(1);
        var tail = await ReadPage(2);
        Assert.Equal(201, head.Total);
        Assert.Equal(201, tail.Total);
        Assert.Equal(middle.Select(task => task.Id).OrderBy(id => id).Prepend(shared.Id), head.Items.Select(task => task.Id));
        Assert.Equal(additionalOnly.Id, Assert.Single(tail.Items).Id);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task GetTasks_CalendarGroup_RestrictsEachSectionToItsOwnVisibility(bool calendarView)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateTaskUserAsync(db, "group-viewer@example.test", "Viewer", canEdit: false, viewScope: DataVisibilityScope.All);
        var visible = await CreateTaskUserAsync(db, "group-visible@example.test", "Visible", canEdit: false);
        var hidden = await CreateTaskUserAsync(db, "group-hidden@example.test", "Hidden", canEdit: false);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = actor.RoleId,
            Section = RolePermissionCatalog.Calendar,
            CanView = true,
            ViewScope = DataVisibilityScope.Specific,
        });
        db.RoleCalendarVisibleUsers.Add(new RoleCalendarVisibleUser { RoleId = actor.RoleId, UserId = visible.Id });
        await CreateTaskAsync(db, actor.Id, null, actor.Id);
        var selected = await CreateTaskAsync(db, actor.Id, null, visible.Id);
        var tasksOnly = await CreateTaskAsync(db, actor.Id, null, hidden.Id);
        var controller = CreateController(db, new RecordingNotificationService(), actor);

        var result = CalendarGroupPage(await controller.GetTasks(null, null, null, null, null, null,
            calendarView: calendarView, assigneeUserIds: [visible.Id, hidden.Id]));

        Assert.Equal(calendarView ? 1 : 2, result.Total);
        Assert.Equal(result.Total, result.Items.Count);
        Assert.Contains(result.Items, task => task.Id == selected.Id);
        Assert.Equal(!calendarView, result.Items.Any(task => task.Id == tasksOnly.Id));
    }

    [Fact]
    public async Task GetTasks_CalendarGroup_IntersectsSingleAssigneeAndPreservesEmptyOrMissingGroup()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "group-single@example.test", "Owner");
        var other = await CreateTaskUserAsync(db, "group-other@example.test", "Other", canEdit: false);
        var own = await CreateTaskAsync(db, actor.Id, null, actor.Id);
        await CreateTaskAsync(db, actor.Id, null, other.Id);
        var shared = await CreateTaskAsync(db, actor.Id, null, other.Id);
        shared.Participants.Add(new TaskJournalParticipant { UserId = actor.Id, Role = "assignee", DisplayName = actor.FullName });
        await db.SaveChangesAsync();
        var controller = CreateController(db, new RecordingNotificationService(), actor);

        var legacy = CalendarGroupPage(await controller.GetTasks(null, null, null, actor.Id, null, null));
        var empty = CalendarGroupPage(await controller.GetTasks(null, null, null, actor.Id, null, null, assigneeUserIds: []));
        var intersection = CalendarGroupPage(await controller.GetTasks(null, null, null, actor.Id, null, null, assigneeUserIds: [other.Id]));

        Assert.Equal(new[] { own.Id, shared.Id }, legacy.Items.Select(task => task.Id).OrderBy(id => id));
        Assert.Equal(legacy.Items.Select(task => task.Id), empty.Items.Select(task => task.Id));
        Assert.Equal(1, intersection.Total);
        Assert.Equal(shared.Id, Assert.Single(intersection.Items).Id);
    }

    [Fact]
    public async Task GetTasks_CalendarGroup_ValidatesPositiveIdsAndRawLengthBeforeDeduplication()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "group-limit@example.test", "Owner");
        var task = await CreateTaskAsync(db, actor.Id, null, actor.Id);
        var controller = CreateController(db, new RecordingNotificationService(), actor);

        var limit = CalendarGroupPage(await controller.GetTasks(null, null, null, null, null, null,
            calendarView: true, assigneeUserIds: Enumerable.Repeat(actor.Id, 500).ToArray()));
        Assert.Equal(task.Id, Assert.Single(limit.Items).Id);
        int[][] invalid = [[actor.Id, 0], [-1], Enumerable.Repeat(actor.Id, 501).ToArray()];
        foreach (var ids in invalid)
        {
            var action = await controller.GetTasks(null, null, null, null, null, null, calendarView: true, assigneeUserIds: ids);
            Assert.IsType<BadRequestObjectResult>(action.Result);
        }
    }

    private static PagedResponse<TaskJournalItemDto> CalendarGroupPage(ActionResult<PagedResponse<TaskJournalItemDto>> action)
        => Assert.IsType<PagedResponse<TaskJournalItemDto>>(Assert.IsType<OkObjectResult>(action.Result).Value);
}
