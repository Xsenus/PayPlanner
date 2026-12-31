using System.Data.Common;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private static CreateTaskJournalCommentRequest CommentBody(Guid key, string text = "Комментарий", bool visible = false)
        => JsonSerializer.Deserialize<CreateTaskJournalCommentRequest>(
            JsonSerializer.Serialize(new { clientRequestId = key, text, isExternalCalendarVisible = visible }),
            JsonSerializerOptions.Web)!;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CommentSubmission_RetryAfterLostResponseDoesNotRepeatDelivery(bool visible)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var executor = await CreateTaskUserAsync(db, "executor@example.test", "Исполнитель", canEdit: false);
        var task = await CreateTaskAsync(db, author.Id, null, executor.Id);
        var notifications = new RecordingNotificationService();
        var calendar = new RecordingExternalCalendarTaskSyncOutbox();
        var realtime = new RecordingRealtimeNotificationPublisher { FailTaskJournalChange = true };
        var controller = CreateController(db, notifications, executor, externalCalendarTaskSyncOutbox: calendar, realtimePublisher: realtime);
        var key = Guid.NewGuid();
        await Assert.ThrowsAsync<IOException>(() => controller.CreateComment(task.Id, CommentBody(key, "  Комментарий  ", visible), default));
        db.ChangeTracker.Clear();
        var original = await db.TaskJournalComments.AsNoTracking().SingleAsync();
        var savedAt = await db.TaskJournalItems.AsNoTracking().Select(item => item.UpdatedAt).SingleAsync();

        var response = await controller.CreateComment(task.Id, CommentBody(key, visible: visible), default);
        var receipt = Assert.IsType<TaskJournalCommentDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(original.Id, receipt.Id);
        Assert.Equal("{}", receipt.MetadataJson);
        Assert.Equal(visible, receipt.IsExternalCalendarVisible);
        var history = await controller.GetComments(task.Id, default);
        var rows = Assert.IsAssignableFrom<IEnumerable<TaskJournalCommentDto>>(Assert.IsType<OkObjectResult>(history.Result).Value);
        Assert.Equal("{}", Assert.Single(rows).MetadataJson);
        Assert.Single(await db.TaskJournalComments.AsNoTracking().ToArrayAsync());
        Assert.Equal(savedAt, await db.TaskJournalItems.AsNoTracking().Select(item => item.UpdatedAt).SingleAsync());
        Assert.Single(notifications.CommentTaskIds);
        Assert.Equal(visible ? 1 : 0, calendar.TaskIds.Count);
        Assert.Equal(1, realtime.TaskJournalChangeCount);
    }

    [Fact]
    public async Task CommentSubmission_KeyBoundToPayloadTaskAndActor()
    {
        await using var db = await CreateContextAsync();
        var one = await CreateAdminUserAsync(db, "one@example.test", "Первый");
        var two = await CreateAdminUserAsync(db, "two@example.test", "Второй");
        var task = await CreateTaskAsync(db, one.Id, null, two.Id);
        var other = await CreateTaskAsync(db, one.Id, null, two.Id);
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, one);
        var key = Guid.NewGuid();

        Assert.IsType<CreatedResult>((await controller.CreateComment(task.Id, CommentBody(key), default)).Result);
        Assert.IsType<ConflictObjectResult>((await controller.CreateComment(task.Id, CommentBody(key, "Другой текст"), default)).Result);
        Assert.IsType<ConflictObjectResult>((await controller.CreateComment(task.Id, CommentBody(key, visible: true), default)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.CreateComment(task.Id, CommentBody(Guid.Empty), default)).Result);
        Assert.IsType<CreatedResult>((await controller.CreateComment(task.Id, CommentBody(Guid.NewGuid()), default)).Result);
        Assert.IsType<CreatedResult>((await controller.CreateComment(other.Id, CommentBody(key), default)).Result);
        Assert.IsType<CreatedResult>((await CreateController(db, notifications, two).CreateComment(task.Id, CommentBody(key), default)).Result);
        Assert.Equal(4, await db.TaskJournalComments.CountAsync());
        Assert.Equal(4, notifications.CommentTaskIds.Count);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CommentSubmission_RechecksAccessBeforeWriteAndReplay(bool replay)
    {
        var revoke = new RevokeCommentAccessOnTaskRead();
        await using var db = await CreateContextAsync(revoke);
        var author = await CreateAdminUserAsync(db, "author@example.test", "Автор");
        var executor = await CreateTaskUserAsync(db, "writer@example.test", "Исполнитель", canEdit: false);
        var task = await CreateTaskAsync(db, author.Id, null, executor.Id);
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, executor);
        var body = CommentBody(Guid.NewGuid());
        if (replay)
        {
            Assert.IsType<CreatedResult>((await controller.CreateComment(task.Id, body, default)).Result);
        }
        db.ChangeTracker.Clear();
        revoke.RoleId = executor.RoleId;

        var result = await controller.CreateComment(task.Id, body, default);

        Assert.Null(revoke.RoleId);
        Assert.IsType<ForbidResult>(result.Result);
        Assert.Equal(replay ? 1 : 0, await db.TaskJournalComments.CountAsync());
        Assert.Equal(replay ? 1 : 0, notifications.CommentTaskIds.Count);
    }

    [Theory]
    [InlineData("observer")]
    [InlineData("unapproved")]
    public async Task CommentSubmission_ChangedContributorCannotReuseEarlierReceipt(string change)
    {
        await using var db = await CreateContextAsync();
        var author = await CreateAdminUserAsync(db, "creator@example.test", "Автор");
        var writer = await CreateTaskUserAsync(db, "contributor@example.test", "Исполнитель", canEdit: false);
        var task = await CreateTaskAsync(db, author.Id, null, author.Id);
        task.Participants.Add(new TaskJournalParticipant
        {
            UserId = writer.Id,
            Role = "assignee",
            DisplayName = writer.FullName,
            Email = writer.Email,
        });
        await db.SaveChangesAsync();
        var notifications = new RecordingNotificationService();
        var controller = CreateController(db, notifications, writer);
        var request = CommentBody(Guid.NewGuid());
        Assert.IsType<CreatedResult>((await controller.CreateComment(task.Id, request, default)).Result);

        // Simulate an independent change while the original participant is still tracked.
        if (change == "observer")
        {
            await db.TaskJournalParticipants.Where(row => row.TaskJournalItemId == task.Id && row.UserId == writer.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(row => row.Role, "observer"));
        }
        else
        {
            await db.Users.Where(user => user.Id == writer.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(user => user.IsApproved, false));
        }

        Assert.IsType<ForbidResult>((await controller.CreateComment(task.Id, request, default)).Result);
        Assert.IsType<ForbidResult>((await controller.CreateComment(task.Id, CommentBody(Guid.NewGuid()), default)).Result);
        Assert.Single(await db.TaskJournalComments.AsNoTracking().ToArrayAsync());
        Assert.Single(notifications.CommentTaskIds);
    }

    [Fact]
    public async Task CommentSubmission_ConcurrentRetryAndOlderHistoryKeepOneReceipt()
    {
        var connection = new SqliteConnectionStringBuilder
        {
            DataSource = $"comments_{Guid.NewGuid():N}",
            Mode = SqliteOpenMode.Memory,
            Cache = SqliteCacheMode.Shared,
            Pooling = false,
        }.ConnectionString;
        await using var keeper = new SqliteConnection(connection);
        await keeper.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection);
        await using var first = new PaymentContext(options.Options);
        await first.Database.EnsureCreatedAsync();
        var author = await CreateAdminUserAsync(first, "writer@example.test", "Автор");
        var task = await CreateTaskAsync(first, author.Id, null, author.Id);
        var pause = new PauseCommentSave();
        await using var other = new PaymentContext(options.AddInterceptors(pause).Options);
        var notifications = new RecordingNotificationService();
        var body = CommentBody(Guid.NewGuid());
        var controller = CreateController(first, notifications, author);
        var pending = CreateController(other, notifications, author).CreateComment(task.Id, body, default);
        await pause.Reached.Task.WaitAsync(TimeSpan.FromSeconds(30));
        try
        {
            var competing = await controller.CreateComment(task.Id, body, default);
            Assert.Equal(423, Assert.IsType<ObjectResult>(competing.Result).StatusCode);
        }
        finally { pause.Release.TrySetResult(); }
        var created = Assert.IsType<CreatedResult>((await pending.WaitAsync(TimeSpan.FromSeconds(30))).Result);
        var original = Assert.IsType<TaskJournalCommentDto>(created.Value);

        first.TaskJournalComments.AddRange(Enumerable.Range(1, 201).Select(i => new TaskJournalComment
        {
            TaskJournalItemId = task.Id,
            AuthorUserId = author.Id,
            AuthorName = author.FullName,
            Text = $"Событие {i}",
            Kind = "system",
            CreatedAt = DateTime.UtcNow.AddSeconds(i),
        }));
        await first.SaveChangesAsync();
        var retry = Assert.IsType<OkObjectResult>((await controller.CreateComment(task.Id, body, default)).Result);
        Assert.Equal(original.Id, Assert.IsType<TaskJournalCommentDto>(retry.Value).Id);
        Assert.Equal(1, await first.TaskJournalComments.CountAsync(item => item.Kind == "comment"));
        Assert.Single(notifications.CommentTaskIds);
    }

    private sealed class PauseCommentSave : SaveChangesInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context!.ChangeTracker.Entries<TaskJournalComment>().Any(entry => entry.State == EntityState.Added))
            {
                Reached.TrySetResult();
                await Release.Task.WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
            }
            return result;
        }
    }

    private sealed class RevokeCommentAccessOnTaskRead : DbCommandInterceptor
    {
        public int? RoleId { get; set; }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (RoleId is int roleId && command.CommandText.Contains("FROM \"TaskJournalItems\"", StringComparison.Ordinal))
            {
                RoleId = null;
                await using var update = command.Connection!.CreateCommand();
                update.CommandText = "UPDATE RolePermissions SET CanView = 0 WHERE RoleId = @role";
                var role = update.CreateParameter();
                role.ParameterName = "@role";
                role.Value = roleId;
                update.Parameters.Add(role);
                Assert.Equal(1, await update.ExecuteNonQueryAsync(cancellationToken));
            }
            return result;
        }
    }
}
