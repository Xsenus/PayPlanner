using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private const int CaseConversationPageSize = 50;

    [HttpGet("{id:int}/conversation/feed")]
    public async Task<ActionResult<CaseConversationFeedPage>> GetConversationFeed(
        int id, [FromQuery] string? before, [FromQuery] string? search, CancellationToken ct,
        [FromQuery] DateOnly? fromDate = null, [FromQuery] DateOnly? toDate = null, [FromQuery] bool unreadOnly = false)
    {
        if (await RequireCasesPermissionAsync(static permission => permission.CanView, ct) is { } forbidden)
            return forbidden;
        var visibility = await ResolveCasesVisibilityAsync(ct);
        if (visibility is null) return Unauthorized();
        var history = await LoadCaseHistoryAsync(id, visibility, ct);
        if (history is null) return NotFound();

        var term = search?.Trim();
        if (term is { Length: > 120 }) return BadRequest("Введите не более 120 символов для поиска.");
        if (!IsValidConversationPeriod(fromDate, toDate))
            return BadRequest("Укажите допустимый период. Дата начала должна быть не позже даты окончания.");
        var timeZone = CalendarTimeZoneHelper.ResolveTimeZone(history.TimeZoneId);
        var (start, end) = ResolveConversationPeriod(fromDate, toDate, timeZone);
        // The legacy entry IDs are line positions. Reject a cursor if those lines may have shifted.
        var snapshot = Convert.ToHexString(SHA256.HashData(
            JsonSerializer.SerializeToUtf8Bytes(new { history.EventHistory, history.TimeZoneId, Search = term, fromDate, toDate, unreadOnly })));
        CaseConversationCursor? cursor = null;
        if (!string.IsNullOrEmpty(before))
        {
            if (!TryReadCaseConversationCursor(before, out cursor) || cursor.CaseId != id)
                return BadRequest("Некорректная страница переписки.");
            if (!string.Equals(snapshot, cursor.Snapshot, StringComparison.Ordinal))
                return Conflict(new { message = "Переписка изменилась. Загрузите её с начала." });
        }

        List<ClientCaseConversationEntryDto> caseEntries = unreadOnly ? [] : MapCaseConversation(id, history.EventHistory, timeZone)
            .Where(entry => (!start.HasValue && !end.HasValue)
                || entry.OccurredAt is { } occurredAt
                && (!start.HasValue || occurredAt >= start.Value) && (!end.HasValue || occurredAt < end.Value))
            .Where(entry => cursor is null || CompareConversationPosition(
                entry.OccurredAt ?? DateTime.MinValue, false, entry.Id, cursor) < 0)
            .ToList();
        if (string.IsNullOrEmpty(term))
        {
            caseEntries = caseEntries.Take(CaseConversationPageSize + 1).ToList();
            await PopulateConversationAttachmentsAsync(id, caseEntries, ct);
        }
        else
        {
            await PopulateConversationAttachmentsAsync(id, caseEntries, ct);
            caseEntries = caseEntries.Where(entry =>
                    entry.Text.Contains(term, StringComparison.OrdinalIgnoreCase)
                    || entry.AuthorName.Contains(term, StringComparison.OrdinalIgnoreCase)
                    || entry.Attachments.Any(file => file.FileName.Contains(term, StringComparison.OrdinalIgnoreCase)))
                .Take(CaseConversationPageSize + 1).ToList();
        }

        List<CaseTaskConversationMessage> taskEntries = [];
        if (await ResolveTaskVisibilityAsync(ct) is { } taskVisibility)
        {
            var visibleCase = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(visibility).Where(item => item.Id == id);
            var query = FilterTaskConversationPeriod(BuildTaskConversationQuery(id, visibleCase, taskVisibility, unreadOnly), start, end);
            if (cursor is not null)
            {
                var beforeTime = cursor.OccurredAt;
                var beforeId = cursor.IsTask ? cursor.Id : 0;
                query = query.Where(message => message.CreatedAt < beforeTime
                    || (message.CreatedAt == beforeTime && message.Id < beforeId));
            }
            taskEntries = await ReadTaskConversationRowsAsync(query, term, CaseConversationPageSize + 1, chronological: true, ct);
        }

        var entries = caseEntries.Select(entry => new CaseConversationFeedItem(
                entry.Id, entry.OccurredAt, entry, null))
            .Concat(taskEntries.Select(entry => new CaseConversationFeedItem(entry.Id, entry.CreatedAt, null, entry)))
            .OrderByDescending(entry => entry.OccurredAt ?? DateTime.MinValue)
            .ThenByDescending(entry => entry.TaskMessage is not null)
            .ThenByDescending(entry => entry.Id)
            .Take(CaseConversationPageSize + 1)
            .ToList();
        string? nextBefore = null;
        if (entries.Count > CaseConversationPageSize)
        {
            entries.RemoveAt(CaseConversationPageSize);
            var last = entries[^1];
            nextBefore = WebEncoders.Base64UrlEncode(JsonSerializer.SerializeToUtf8Bytes(
                new CaseConversationCursor(id, snapshot, DateTime.SpecifyKind(last.OccurredAt ?? DateTime.MinValue, DateTimeKind.Utc),
                    last.TaskMessage is not null, last.Id)));
        }
        return Ok(new CaseConversationFeedPage(entries, nextBefore));
    }

    private static bool IsValidConversationPeriod(DateOnly? from, DateOnly? to)
        => from != DateOnly.MinValue && to != DateOnly.MaxValue && to != DateOnly.MinValue
            && (!from.HasValue || !to.HasValue || from.Value <= to.Value);

    private static (DateTime? Start, DateTime? End) ResolveConversationPeriod(DateOnly? from, DateOnly? to, TimeZoneInfo timeZone)
        => (from.HasValue ? CalendarTimeZoneHelper.FromUserLocalToUtc(from.Value.ToDateTime(TimeOnly.MinValue), timeZone) : null,
            to.HasValue ? CalendarTimeZoneHelper.FromUserLocalToUtc(to.Value.AddDays(1).ToDateTime(TimeOnly.MinValue), timeZone) : null);

    private static int CompareConversationPosition(DateTime occurredAt, bool isTask, int id, CaseConversationCursor cursor)
    {
        var time = occurredAt.CompareTo(cursor.OccurredAt);
        if (time != 0) return time;
        var source = isTask.CompareTo(cursor.IsTask);
        return source == 0 ? id.CompareTo(cursor.Id) : source;
    }

    private static bool TryReadCaseConversationCursor(string value,
        [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out CaseConversationCursor? cursor)
    {
        cursor = null;
        if (value.Length > 512) return false;
        try
        {
            cursor = JsonSerializer.Deserialize<CaseConversationCursor>(WebEncoders.Base64UrlDecode(value));
            return cursor is { Snapshot.Length: 64, CaseId: > 0, Id: > 0, OccurredAt.Kind: DateTimeKind.Utc };
        }
        catch (Exception error) when (error is FormatException or JsonException or ArgumentException)
        {
            return false;
        }
    }

    private sealed record CaseConversationCursor(int CaseId, string Snapshot, DateTime OccurredAt, bool IsTask, int Id);
    public sealed record CaseConversationFeedPage(IReadOnlyList<CaseConversationFeedItem> Items, string? NextBefore);
    public sealed record CaseConversationFeedItem(int Id, DateTime? OccurredAt,
        ClientCaseConversationEntryDto? CaseMessage, CaseTaskConversationMessage? TaskMessage);
}
