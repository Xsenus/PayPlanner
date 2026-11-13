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
        int id, [FromQuery] int? beforeId, [FromQuery] int? taskId, [FromQuery] string? search, CancellationToken ct)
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

        var term = search?.Trim();
        if (term is { Length: > 120 }) return BadRequest("Введите не более 120 символов для поиска.");
        var isPostgres = _db.Database.IsNpgsql();
        if (!string.IsNullOrEmpty(term) && isPostgres)
        {
            var pattern = "%" + term.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            query = query.Where(message =>
                EF.Functions.ILike(message.Text, pattern, "\\")
                || (message.AuthorUser != null && EF.Functions.ILike(message.AuthorUser.FullName, pattern, "\\"))
                || message.Attachments.Any(file => EF.Functions.ILike(file.FileName, pattern, "\\")));
        }

        const int pageSize = 50;
        var rows = !string.IsNullOrEmpty(term) && !isPostgres
            ? await FindTaskConversationMatchesAsync(query, term, pageSize + 1, ct)
            : await ProjectTaskConversation(query.OrderByDescending(message => message.Id).Take(pageSize + 1)).ToListAsync(ct);
        return Ok(new CaseTaskConversationPage(rows.Take(pageSize).ToArray(), rows.Count > pageSize ? rows[pageSize - 1].Id : null));
    }

    private static IQueryable<CaseTaskConversationMessage> ProjectTaskConversation(IQueryable<InternalChatMessage> query)
        => query.Select(message => new CaseTaskConversationMessage(
            message.Id,
            message.Thread.TaskJournalItemId!.Value,
            message.Thread.TaskJournalItem!.Title,
            message.CreatedAt,
            message.AuthorUser == null ? null : message.AuthorUser.FullName,
            message.Text,
            message.Attachments.OrderBy(file => file.Id).Select(file => new CaseTaskConversationFile(
                file.Id, file.FileName, file.ContentType, file.Size)).ToArray()));

    // SQLite's case folding covers ASCII only. Scan authorized rows in bounded batches.
    private static async Task<List<CaseTaskConversationMessage>> FindTaskConversationMatchesAsync(
        IQueryable<InternalChatMessage> query, string term, int limit, CancellationToken ct)
    {
        const int batchSize = 100;
        var matches = new List<CaseTaskConversationMessage>(limit);
        var batchQuery = query;
        while (matches.Count < limit)
        {
            var batch = await ProjectTaskConversation(batchQuery.OrderByDescending(message => message.Id).Take(batchSize))
                .ToListAsync(ct);
            matches.AddRange(batch.Where(message =>
                message.Text.Contains(term, StringComparison.OrdinalIgnoreCase)
                || message.AuthorName?.Contains(term, StringComparison.OrdinalIgnoreCase) == true
                || message.Attachments.Any(file => file.FileName.Contains(term, StringComparison.OrdinalIgnoreCase)))
                .Take(limit - matches.Count));
            if (batch.Count < batchSize) break;
            var lastId = batch[^1].Id;
            batchQuery = query.Where(message => message.Id < lastId);
        }
        return matches;
    }

    public sealed record CaseTaskConversationPage(IReadOnlyList<CaseTaskConversationMessage> Items, int? NextBeforeId);
    public sealed record CaseTaskConversationMessage(int Id, int TaskId, string TaskTitle, DateTime CreatedAt,
        string? AuthorName, string Text, IReadOnlyList<CaseTaskConversationFile> Attachments);
    public sealed record CaseTaskConversationFile(int Id, string FileName, string ContentType, long Size);
}
