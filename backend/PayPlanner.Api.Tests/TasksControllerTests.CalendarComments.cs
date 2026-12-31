using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Fact]
    public async Task CalendarComments_QueueFailureRollsBackTheRevocationAndAllowsRetry()
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var task = await CreateTaskAsync(db, author.Id, null, author.Id);
        var row = CalendarCommentRow(task, author, "Разрешён");
        db.TaskJournalComments.Add(row);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var notifications = new RecordingNotificationService();
        var failed = CreateController(db, notifications, author,
            externalCalendarTaskSyncOutbox: new ThrowingExternalCalendarTaskSyncOutbox());
        var response = await failed.RevokeCalendarComment(task.Id, row.Id, default);
        Assert.Equal(503, Assert.IsType<ObjectResult>(response.Result).StatusCode);
        Assert.True((await db.TaskJournalComments.AsNoTracking().SingleAsync()).IsExternalCalendarVisible);
        db.ChangeTracker.Clear();
        var retry = CreateController(db, notifications, author,
            externalCalendarTaskSyncOutbox: new ExternalCalendarTaskSyncOutbox(db, new()));
        Assert.IsType<OkObjectResult>((await retry.RevokeCalendarComment(task.Id, row.Id, default)).Result);
        Assert.False((await db.TaskJournalComments.AsNoTracking().SingleAsync()).IsExternalCalendarVisible);
        Assert.Equal(task.Id, (await db.ExternalCalendarTaskSyncRequests.AsNoTracking().SingleAsync()).TaskJournalItemId);
    }

    private static TaskJournalComment CalendarCommentRow(
        TaskJournalItem task, User author, string text, int minute = 0, string kind = "comment", bool visible = true)
        => new()
        {
            TaskJournalItemId = task.Id,
            AuthorUserId = author.Id,
            AuthorName = author.FullName,
            Kind = kind,
            Text = text,
            IsExternalCalendarVisible = visible,
            ExternalSource = visible ? "crm" : null,
            ExternalAuthorTrust = visible ? "verified-crm-user" : null,
            CreatedAt = new DateTime(2026, 8, 1, 12, 0, 0, DateTimeKind.Utc).AddMinutes(minute),
        };

    private static TaskCalendarCommentPreviewDto CalendarPreview(ActionResult<TaskCalendarCommentPreviewDto> response)
        => Assert.IsType<TaskCalendarCommentPreviewDto>(Assert.IsType<OkObjectResult>(response.Result).Value);

    [Fact]
    public async Task CalendarComments_PreviewUsesFullExportOrderAndExcludesFilesInternalDataAndOtherTasks()
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var reader = await CreateTaskUserAsync(db, "reader@example.test", "Исполнитель", canEdit: false, canExport: false);
        var task = await CreateTaskAsync(db, author.Id, null, reader.Id);
        var other = await CreateTaskAsync(db, author.Id, null, reader.Id);
        var first = CalendarCommentRow(task, author, "Первая строка\nВторая строка 📅");
        first.MetadataJson = """{"internal":"private-calendar-data"}""";
        var second = CalendarCommentRow(task, reader, "Второй", minute: 1);
        var third = CalendarCommentRow(task, author, "Третий", minute: 1);
        var deleted = CalendarCommentRow(task, author, "Удалён");
        deleted.ExternalDeletedAt = deleted.CreatedAt.AddMinutes(1);
        db.TaskJournalComments.AddRange(second, first, third, deleted,
            CalendarCommentRow(task, reader, "Событие", kind: "system"),
            CalendarCommentRow(task, reader, "private-file.pdf", kind: "file"),
            CalendarCommentRow(other, reader, "Другая задача"));
        db.TaskJournalFiles.Add(new TaskJournalFile
        {
            TaskJournalItemId = task.Id,
            DocumentKey = "test",
            UploadedByName = reader.FullName,
            OriginalFileName = "private-file.pdf",
            StoredFileName = "private-file.pdf",
            StoragePath = "private-file.pdf",
        });
        // The journal shows only its newest 200 rows. Exported comments can precede them.
        db.TaskJournalComments.AddRange(Enumerable.Range(2, 201)
            .Select(i => CalendarCommentRow(task, author, $"Внутренний {i}", i, visible: false)));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var calendar = new RecordingExternalCalendarTaskSyncOutbox();
        var realtime = new RecordingRealtimeNotificationPublisher();
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, reader, externalCalendarTaskSyncOutbox: calendar, realtimePublisher: realtime);

        var preview = CalendarPreview(await controller.GetCalendarCommentPreview(task.Id, default));

        Assert.False(preview.Truncated);
        Assert.Equal(new[] { first.Id, second.Id, third.Id }, preview.Comments.Select(row => row.Id));
        Assert.Equal(first.Text, preview.Comments[0].Text);
        Assert.All(preview.Comments, row =>
        {
            Assert.Equal(task.Id, row.TaskJournalItemId);
            Assert.True(row.IsExternalCalendarVisible);
            Assert.Equal("{}", row.MetadataJson);
        });
        var json = JsonSerializer.Serialize(preview);
        Assert.DoesNotContain("private-calendar-data", json);
        Assert.DoesNotContain("private-file.pdf", json);
        Assert.Empty(calendar.TaskIds);
        Assert.Empty(notifications.CommentTaskIds);
        Assert.Equal(0, realtime.TaskJournalChangeCount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CalendarComments_PreviewStopsAtFirstWholeCommentThatDoesNotFit(bool longTask)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var task = await CreateTaskAsync(db, author.Id, null, author.Id);
        if (longTask)
        {
            task.Description = new string('Д', 1600);
            task.Result = new string('Р', 1600);
        }
        var first = CalendarCommentRow(task, author, new string('А', 4000));
        db.TaskJournalComments.AddRange(first,
            CalendarCommentRow(task, author, new string('Б', 3500), minute: 1),
            CalendarCommentRow(task, author, "Короткий", minute: 2));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), author);

        var preview = CalendarPreview(await controller.GetCalendarCommentPreview(task.Id, default));

        Assert.True(preview.Truncated);
        if (longTask)
        {
            Assert.Empty(preview.Comments);
        }
        else
        {
            var row = Assert.Single(preview.Comments);
            Assert.Equal(first.Id, row.Id);
            Assert.Equal(first.Text, row.Text);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CalendarComments_AuthorWithoutEditCanRevokeOnceAndRetryWithoutRedelivery(bool visible)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var writer = await CreateTaskUserAsync(db, "writer@example.test", "Исполнитель", canEdit: false);
        var task = await CreateTaskAsync(db, author.Id, null, writer.Id);
        var initial = CreateController(db, new RecordingNotificationService(), writer,
            externalCalendarTaskSyncOutbox: new RecordingExternalCalendarTaskSyncOutbox());
        var created = await initial.CreateComment(task.Id, CommentBody(Guid.NewGuid(), visible: visible), default);
        Assert.IsType<CreatedResult>(created.Result);
        var original = await db.TaskJournalComments.AsNoTracking().SingleAsync();
        db.ChangeTracker.Clear();

        var notifications = new RecordingNotificationService();
        var calendar = new RecordingExternalCalendarTaskSyncOutbox();
        var realtime = new RecordingRealtimeNotificationPublisher();
        var controller = CreateController(db, notifications, writer, externalCalendarTaskSyncOutbox: calendar, realtimePublisher: realtime);
        var before = CalendarPreview(await controller.GetCalendarCommentPreview(task.Id, default));
        Assert.Equal(visible, before.Comments.Any());

        async Task RevokeAsync()
        {
            var response = await controller.RevokeCalendarComment(task.Id, original.Id, default);
            var current = Assert.IsType<TaskJournalCommentDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
            Assert.Equal(original.Id, current.Id);
            Assert.Equal(original.Text, current.Text);
            Assert.False(current.IsExternalCalendarVisible);
            Assert.Equal("{}", current.MetadataJson);
        }

        await RevokeAsync();
        db.ChangeTracker.Clear();
        var saved = await db.TaskJournalComments.AsNoTracking().SingleAsync();
        Assert.False(saved.IsExternalCalendarVisible);
        Assert.Equal(original.AuthorUserId, saved.AuthorUserId);
        Assert.Equal(original.Text, saved.Text);
        Assert.Equal(original.MetadataJson, saved.MetadataJson);
        var taskUpdatedAt = await db.TaskJournalItems.AsNoTracking().Select(item => item.UpdatedAt).SingleAsync();
        var after = CalendarPreview(await controller.GetCalendarCommentPreview(task.Id, default));
        Assert.Empty(after.Comments);
        Assert.False(after.Truncated);
        await RevokeAsync();

        Assert.Equal(saved.UpdatedAt, await db.TaskJournalComments.AsNoTracking().Select(row => row.UpdatedAt).SingleAsync());
        Assert.Equal(taskUpdatedAt, await db.TaskJournalItems.AsNoTracking().Select(item => item.UpdatedAt).SingleAsync());
        Assert.Equal(visible ? new[] { task.Id } : Array.Empty<int>(), calendar.TaskIds);
        Assert.Equal(visible ? 1 : 0, realtime.TaskJournalChangeCount);
        Assert.Empty(notifications.CommentTaskIds);
        Assert.Empty(notifications.ChangedTasks);
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("other-task")]
    [InlineData("other-author")]
    [InlineData("system")]
    [InlineData("file")]
    public async Task CalendarComments_RevokeDoesNotDiscloseOrModifyIneligibleRowsEvenToAdmin(string reason)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var writer = await CreateTaskUserAsync(db, "writer@example.test", "Исполнитель", canEdit: false);
        var task = await CreateTaskAsync(db, admin.Id, null, writer.Id);
        var other = await CreateTaskAsync(db, admin.Id, null, writer.Id);
        var comment = CalendarCommentRow(task, reason == "other-author" ? writer : admin, "Сохранён",
            kind: reason is "system" or "file" ? reason : "comment");
        db.TaskJournalComments.Add(comment);
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        var calendar = new RecordingExternalCalendarTaskSyncOutbox();
        var realtime = new RecordingRealtimeNotificationPublisher();
        var controller = CreateController(db, notifications, admin, externalCalendarTaskSyncOutbox: calendar, realtimePublisher: realtime);

        var response = await controller.RevokeCalendarComment(
            reason == "other-task" ? other.Id : task.Id, reason == "missing" ? comment.Id + 1 : comment.Id, default);

        Assert.IsType<NotFoundResult>(response.Result);
        Assert.True((await db.TaskJournalComments.AsNoTracking().SingleAsync()).IsExternalCalendarVisible);
        Assert.Empty(calendar.TaskIds);
        Assert.Empty(notifications.CommentTaskIds);
        Assert.Equal(0, realtime.TaskJournalChangeCount);
    }

    [Theory]
    [InlineData("permission")]
    [InlineData("approval")]
    [InlineData("assignee")]
    [InlineData("sales-request")]
    public async Task CalendarComments_PreviewAndRevokeRecheckCurrentTaskReadAccess(string change)
    {
        await using var db = await CreateContextAsync();
        var admin = await CreateAdminUserAsync(db, "admin@example.test", "Администратор");
        var writer = await CreateTaskUserAsync(db, "writer@example.test", "Исполнитель", canEdit: false);
        var task = await CreateTaskAsync(db, admin.Id, null, writer.Id);
        var comment = CalendarCommentRow(task, writer, "Сохранён");
        db.TaskJournalComments.Add(comment);
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        var calendar = new RecordingExternalCalendarTaskSyncOutbox();
        var realtime = new RecordingRealtimeNotificationPublisher();
        var controller = CreateController(db, notifications, writer, externalCalendarTaskSyncOutbox: calendar, realtimePublisher: realtime);
        Assert.Single(CalendarPreview(await controller.GetCalendarCommentPreview(task.Id, default)).Comments);

        // Simulate an independent change while the old user, role and task are still tracked.
        switch (change)
        {
            case "permission":
                await db.RolePermissions.Where(row => row.RoleId == writer.RoleId)
                    .ExecuteUpdateAsync(update => update.SetProperty(row => row.CanView, false));
                break;
            case "approval":
                await db.Users.Where(row => row.Id == writer.Id)
                    .ExecuteUpdateAsync(update => update.SetProperty(row => row.IsApproved, false));
                break;
            case "assignee":
                await db.TaskJournalItems.Where(row => row.Id == task.Id)
                    .ExecuteUpdateAsync(update => update.SetProperty(row => row.AssigneeUserId, admin.Id));
                break;
            case "sales-request":
                var status = new SalesRequestStatus { Key = "calendar-test", Title = "Новая" };
                db.SalesRequestStatuses.Add(status);
                await db.SaveChangesAsync();
                var sale = new SalesRequest
                {
                    StatusId = status.Id,
                    ResponsibleUserId = admin.Id,
                    CreatedByUserId = admin.Id,
                    Summary = "Заявка",
                };
                db.SalesRequests.Add(sale);
                await db.SaveChangesAsync();
                await db.TaskJournalItems.Where(row => row.Id == task.Id)
                    .ExecuteUpdateAsync(update => update.SetProperty(row => row.SalesRequestId, sale.Id));
                break;
        }

        var preview = await controller.GetCalendarCommentPreview(task.Id, default);
        var revoke = await controller.RevokeCalendarComment(task.Id, comment.Id, default);

        if (change is "permission" or "approval")
        {
            Assert.IsType<ForbidResult>(preview.Result);
            Assert.IsType<ForbidResult>(revoke.Result);
        }
        else
        {
            Assert.IsType<NotFoundResult>(preview.Result);
            Assert.IsType<NotFoundResult>(revoke.Result);
        }
        Assert.True((await db.TaskJournalComments.AsNoTracking().SingleAsync()).IsExternalCalendarVisible);
        Assert.Empty(calendar.TaskIds);
        Assert.Empty(notifications.CommentTaskIds);
        Assert.Equal(0, realtime.TaskJournalChangeCount);
    }
}
