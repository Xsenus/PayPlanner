using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Controllers;

public partial class TasksController
{
    [HttpGet("{id:int}/comments/calendar-preview")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<TaskCalendarCommentPreviewDto>> GetCalendarCommentPreview(int id, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (access?.Permission?.CanView != true) return Forbid();

        var task = await _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(access.Visibility, _db)
            .SingleOrDefaultAsync(item => item.Id == id, ct);
        if (task is null) return NotFound();

        var comments = await ExternalCalendarCommentBlockService.LoadForTasksAsync(_db, [id], ct);
        var selected = comments.GetValueOrDefault(id) ?? [];
        var result = ExternalCalendarCommentBlockService.BuildForTask(task, selected);
        var preview = selected.Take(result.ExportedCount).Select(item =>
        {
            var dto = MapComment(item);
            dto.AuthorName = ExternalCalendarCommentBlockService.ExportAuthor(item.AuthorName);
            dto.Text = ExternalCalendarCommentBlockService.ExportText(item.Text);
            return dto;
        }).ToArray();
        return Ok(new TaskCalendarCommentPreviewDto(preview, result.Truncated));
    }

    [HttpDelete("{id:int}/comments/{commentId:int}/calendar-visibility")]
    public async Task<ActionResult<TaskJournalCommentDto>> RevokeCalendarComment(int id, int commentId, CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (!userId.HasValue) return Unauthorized();
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (access?.Permission?.CanView != true) return Forbid();
        if (!await _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(access.Visibility, _db)
            .AnyAsync(item => item.Id == id, ct)) return NotFound();

        await using var lease = await TaskDeadlineRequestLease.TryAcquireAsync(_db, userId.Value, id, ct);
        if (lease is null)
            return StatusCode(423, new { message = "Задача или доступ сейчас изменяются. Повторите попытку." });
        var current = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        if (current?.Permission?.CanView != true || current.Visibility.UserId != userId.Value) return Forbid();
        var task = await _db.TaskJournalItems.ApplyTaskVisibility(current.Visibility, _db)
            .SingleOrDefaultAsync(item => item.Id == id, ct);
        if (task is null) return NotFound();

        var comment = await _db.TaskJournalComments.SingleOrDefaultAsync(item =>
            item.Id == commentId && item.TaskJournalItemId == id && item.AuthorUserId == userId.Value
            && item.Kind == "comment" && item.ExternalDeletedAt == null, ct);
        if (comment is null) return NotFound();
        if (!comment.IsExternalCalendarVisible) return Ok(MapComment(comment));

        comment.IsExternalCalendarVisible = false;
        comment.UpdatedAt = task.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        // Persist the outbox request within the same transaction as the revocation.
        // A worker waking before commit will find the row on its next scheduled pass.
        if (_externalCalendarTaskSyncOutbox is not null)
        {
            try
            {
                await _externalCalendarTaskSyncOutbox.EnqueueAsync(id, cancellationToken: ct);
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                return StatusCode(503, new { message = "Не удалось поставить изменение в очередь. Разрешение пока действует. Повторите попытку." });
            }
        }
        await lease.CommitAsync(ct);
        if (_externalCalendarTaskSyncOutbox is null)
            await SafeSyncExternalCalendarTaskAsync(id, ct);
        await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
        return Ok(MapComment(comment));
    }
}
