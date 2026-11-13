using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    [HttpGet("{id:int}/conversation/tasks")]
    public async Task<ActionResult<CaseTaskConversationPage>> GetTaskConversation(
        int id, [FromQuery] int? beforeId, [FromQuery] int? taskId, CancellationToken ct)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
            return forbidden;
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null) return Unauthorized();
        var visibleCase = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(visibility).Where(item => item.Id == id);
        if (!await visibleCase.AnyAsync(ct)) return NotFound();

        var taskVisibility = await ResolveTaskVisibilityAsync(ct);
        if (taskVisibility is null) return Forbid();
        var visibleTasks = _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(taskVisibility, _db);
        var memberships = InternalChatAccess.ActiveAuthorizedMembers(_db)
            .Where(member => member.UserId == visibility.UserId && member.User.IsActive && member.User.IsApproved);
        var query = _db.InternalChatMessages.AsNoTracking()
            .Where(message => message.CaseIdAtPublication == id
                && message.Thread.Kind == InternalChatThreadKinds.Task
                && message.Thread.TaskJournalItemId.HasValue
                && message.DeletedAt == null
                && message.Kind != InternalChatMessageKinds.System
                && visibleCase.Any()
                && visibleTasks.Any(task => task.Id == message.Thread.TaskJournalItemId)
                && memberships.Any(member => member.ThreadId == message.ThreadId
                    && message.Id > (member.HistoryHiddenThroughMessageId ?? 0)));
        if (beforeId.HasValue) query = query.Where(message => message.Id < beforeId.Value);
        if (taskId.HasValue) query = query.Where(message => message.Thread.TaskJournalItemId == taskId.Value);

        const int pageSize = 50;
        var rows = await query.OrderByDescending(message => message.Id).Take(pageSize + 1)
            .Select(message => new CaseTaskConversationMessage(
                message.Id,
                message.Thread.TaskJournalItemId!.Value,
                message.Thread.TaskJournalItem!.Title,
                message.CreatedAt,
                message.AuthorUser == null ? null : message.AuthorUser.FullName,
                message.Text,
                message.Attachments.OrderBy(file => file.Id).Select(file => new CaseTaskConversationFile(
                    file.Id, file.FileName, file.ContentType, file.Size)).ToArray()))
            .ToListAsync(ct);
        return Ok(new CaseTaskConversationPage(rows.Take(pageSize).ToArray(), rows.Count > pageSize ? rows[pageSize - 1].Id : null));
    }

    public sealed record CaseTaskConversationPage(IReadOnlyList<CaseTaskConversationMessage> Items, int? NextBeforeId);
    public sealed record CaseTaskConversationMessage(int Id, int TaskId, string TaskTitle, DateTime CreatedAt,
        string? AuthorName, string Text, IReadOnlyList<CaseTaskConversationFile> Attachments);
    public sealed record CaseTaskConversationFile(int Id, string FileName, string ContentType, long Size);
}
