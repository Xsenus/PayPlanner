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
        int id, [FromQuery] int? beforeId, [FromQuery] int? taskId, [FromQuery] string? search, CancellationToken ct,
        [FromQuery] DateOnly? fromDate = null, [FromQuery] DateOnly? toDate = null, [FromQuery] bool unreadOnly = false)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
            return forbidden;
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null) return Unauthorized();
        var visibleCase = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(visibility).Where(item => item.Id == id);
        if (!await visibleCase.AnyAsync(ct)) return NotFound();

        var taskVisibility = await ResolveTaskVisibilityAsync(ct);
        if (taskVisibility is null) return Forbid();
        var query = BuildTaskConversationQuery(id, visibleCase, taskVisibility, unreadOnly);
        if (beforeId.HasValue) query = query.Where(message => message.Id < beforeId.Value);
        if (taskId.HasValue) query = query.Where(message => message.Thread.TaskJournalItemId == taskId.Value);

        var term = search?.Trim();
        if (term is { Length: > 120 }) return BadRequest("Введите не более 120 символов для поиска.");
        if (!IsValidConversationPeriod(fromDate, toDate))
            return BadRequest("Укажите допустимый период. Дата начала должна быть не позже даты окончания.");
        if (fromDate.HasValue || toDate.HasValue)
        {
            var timeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, visibility.UserId, ct);
            var (start, end) = ResolveConversationPeriod(fromDate, toDate, timeZone);
            query = FilterTaskConversationPeriod(query, start, end);
        }
        var rows = await ReadTaskConversationRowsAsync(query, term, CaseConversationPageSize + 1, chronological: false, ct);
        return Ok(new CaseTaskConversationPage(rows.Take(CaseConversationPageSize).ToArray(),
            rows.Count > CaseConversationPageSize ? rows[CaseConversationPageSize - 1].Id : null));
    }

    private static IQueryable<InternalChatMessage> FilterTaskConversationPeriod(
        IQueryable<InternalChatMessage> query, DateTime? start, DateTime? end)
    {
        if (start.HasValue) query = query.Where(message => message.CreatedAt >= start.Value);
        if (end.HasValue) query = query.Where(message => message.CreatedAt < end.Value);
        return query;
    }

    private IQueryable<InternalChatMessage> BuildTaskConversationQuery(int caseId,
        IQueryable<ClientCase> visibleCase, DataVisibilityAccess taskVisibility, bool unreadOnly)
    {
        var visibleTasks = _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(taskVisibility, _db);
        var memberships = InternalChatAccess.ActiveAuthorizedMembers(_db)
            .Where(member => member.UserId == taskVisibility.UserId && member.User.IsActive && member.User.IsApproved);
        return _db.InternalChatMessages.AsNoTracking()
            .Where(message => message.CaseIdAtPublication == caseId
                && message.Thread.Kind == InternalChatThreadKinds.Task
                && message.Thread.TaskJournalItemId.HasValue
                && message.DeletedAt == null
                && message.Kind != InternalChatMessageKinds.System
                && (!unreadOnly || message.AuthorUserId != taskVisibility.UserId)
                && visibleCase.Any()
                && visibleTasks.Any(task => task.Id == message.Thread.TaskJournalItemId)
                && memberships.Any(member => member.ThreadId == message.ThreadId
                    && message.Id > (member.HistoryHiddenThroughMessageId ?? 0)
                    && (!unreadOnly || message.Id > (member.LastReadMessageId ?? 0))));
    }

    private async Task<List<CaseTaskConversationMessage>> ReadTaskConversationRowsAsync(
        IQueryable<InternalChatMessage> query, string? term, int limit, bool chronological, CancellationToken ct)
    {
        var readableMessages = query;
        var isPostgres = _db.Database.IsNpgsql();
        var mentionTerm = term?.TrimStart('@').TrimStart();
        if (!string.IsNullOrEmpty(term) && isPostgres)
        {
            var pattern = TaskConversationSearchPattern(term);
            var mentionPattern = string.IsNullOrEmpty(mentionTerm) ? null : TaskConversationSearchPattern(mentionTerm);
            var readableMentions = ReadableTaskConversationMentions();
            query = query.Where(message =>
                EF.Functions.ILike(message.Text, pattern, "\\")
                || (message.Thread.TaskJournalItem != null && EF.Functions.ILike(message.Thread.TaskJournalItem.Title, pattern, "\\"))
                || (message.AuthorUser != null && EF.Functions.ILike(message.AuthorUser.FullName, pattern, "\\"))
                || message.Attachments.Any(file => EF.Functions.ILike(file.FileName, pattern, "\\"))
                || (mentionPattern != null && message.Text.Contains("@")
                    && readableMentions.Any(mention => mention.MessageId == message.Id
                        && EF.Functions.ILike(mention.User.FullName, mentionPattern, "\\"))));
        }

        List<CaseTaskConversationMessage> rows;
        if (!string.IsNullOrEmpty(term) && !isPostgres)
        {
            rows = await FindTaskConversationMatchesAsync(query, term, mentionTerm, limit, chronological, ct);
        }
        else
        {
            rows = await ProjectTaskConversation(OrderTaskConversation(query, chronological).Take(limit)).ToListAsync(ct);
            await PopulateTaskConversationMentionsAsync(rows, readableMessages, ct);
        }

        for (var index = 0; index < rows.Count; index++)
        {
            var row = rows[index];
            rows[index] = row with { CreatedAt = DateTime.SpecifyKind(row.CreatedAt, DateTimeKind.Utc) };
        }
        return rows;
    }

    private static string TaskConversationSearchPattern(string term)
        => "%" + term.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";

    private IQueryable<InternalChatMention> ReadableTaskConversationMentions()
        => _db.InternalChatMentions.AsNoTracking()
            .Where(mention => mention.User.IsActive && mention.User.IsApproved && mention.User.FullName.Trim() != "");

    private async Task PopulateTaskConversationMentionsAsync(
        List<CaseTaskConversationMessage> rows, IQueryable<InternalChatMessage> query, CancellationToken ct)
    {
        var mentionMessageIds = rows.Where(row => row.Text.Contains('@')).Select(row => row.Id).ToArray();
        if (mentionMessageIds.Length == 0) return;
        var mentions = await ReadableTaskConversationMentions()
            .Where(mention => mentionMessageIds.Contains(mention.MessageId)
                && query.Any(message => message.Id == mention.MessageId))
            .OrderBy(mention => mention.UserId)
            .Select(mention => new { mention.MessageId, Person = new CaseTaskConversationMention(mention.UserId, mention.User.FullName.Trim()) })
            .ToListAsync(ct);
        var mentionsByMessage = mentions.ToLookup(mention => mention.MessageId, mention => mention.Person);
        for (var index = 0; index < rows.Count; index++)
        {
            var row = rows[index];
            if (mentionsByMessage.Contains(row.Id)) rows[index] = row with { Mentions = mentionsByMessage[row.Id].ToArray() };
        }

        // Only resolve identifiers present in links on this page. Keep them out
        // of mention search, notifications and the list of named participants.
        var links = rows.Where(row => row.Text.Contains('@')).ToDictionary(row => row.Id, row => InternalChatText.LinkIds(row.Text));
        var linkedUsers = links.Values.SelectMany(ids => ids).Distinct().ToArray();
        if (linkedUsers.Length == 0) return;
        var linkedMessages = links.Where(pair => pair.Value.Count > 0).Select(pair => pair.Key).ToArray();
        var participants = await (
            from message in query
            join member in InternalChatAccess.ActiveAuthorizedMembers(_db) on message.ThreadId equals member.ThreadId
            where linkedMessages.Contains(message.Id) && linkedUsers.Contains(member.UserId)
                && member.User.IsActive && member.User.IsApproved && member.User.FullName.Trim() != ""
            select new { MessageId = message.Id, member.UserId }).ToListAsync(ct);
        var allowed = participants.Where(item => links[item.MessageId].Contains(item.UserId))
            .ToLookup(item => item.MessageId, item => item.UserId);
        for (var index = 0; index < rows.Count; index++)
        {
            var row = rows[index];
            if (allowed.Contains(row.Id)) rows[index] = row with { LinkParticipantIds = allowed[row.Id].Order().ToArray() };
        }
    }

    private static IOrderedQueryable<InternalChatMessage> OrderTaskConversation(
        IQueryable<InternalChatMessage> query, bool chronological)
        => chronological
            ? query.OrderByDescending(message => message.CreatedAt).ThenByDescending(message => message.Id)
            : query.OrderByDescending(message => message.Id);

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
    private async Task<List<CaseTaskConversationMessage>> FindTaskConversationMatchesAsync(
        IQueryable<InternalChatMessage> query, string term, string? mentionTerm, int limit, bool chronological, CancellationToken ct)
    {
        const int batchSize = 100;
        var matches = new List<CaseTaskConversationMessage>(limit);
        var batchQuery = query;
        while (matches.Count < limit)
        {
            var batch = await ProjectTaskConversation(OrderTaskConversation(batchQuery, chronological).Take(batchSize))
                .ToListAsync(ct);
            await PopulateTaskConversationMentionsAsync(batch, batchQuery, ct);
            matches.AddRange(batch.Where(message =>
                message.Text.Contains(term, StringComparison.OrdinalIgnoreCase)
                || message.TaskTitle.Contains(term, StringComparison.OrdinalIgnoreCase)
                || message.AuthorName?.Contains(term, StringComparison.OrdinalIgnoreCase) == true
                || message.Attachments.Any(file => file.FileName.Contains(term, StringComparison.OrdinalIgnoreCase))
                || (!string.IsNullOrEmpty(mentionTerm)
                    && message.Mentions.Any(mention => mention.Name.Contains(mentionTerm, StringComparison.OrdinalIgnoreCase))))
                .Take(limit - matches.Count));
            if (batch.Count < batchSize) break;
            var last = batch[^1];
            batchQuery = chronological
                ? query.Where(message => message.CreatedAt < last.CreatedAt
                    || (message.CreatedAt == last.CreatedAt && message.Id < last.Id))
                : query.Where(message => message.Id < last.Id);
        }
        return matches;
    }

    public sealed record CaseTaskConversationPage(IReadOnlyList<CaseTaskConversationMessage> Items, int? NextBeforeId);
    public sealed record CaseTaskConversationMessage(int Id, int TaskId, string TaskTitle, DateTime CreatedAt,
        string? AuthorName, string Text, IReadOnlyList<CaseTaskConversationFile> Attachments)
    {
        public IReadOnlyList<CaseTaskConversationMention> Mentions { get; init; } = [];
        public IReadOnlyList<int> LinkParticipantIds { get; init; } = [];
    }
    public sealed record CaseTaskConversationMention(int UserId, string Name);
    public sealed record CaseTaskConversationFile(int Id, string FileName, string ContentType, long Size);
}
