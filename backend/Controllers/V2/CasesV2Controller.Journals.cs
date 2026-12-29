using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.Postal;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private async Task<ActionResult?> RequireJournalAccessAsync(int caseId, string kind, bool edit, CancellationToken ct)
    {
        if (kind is not ("postal" or "enforcement")) return NotFound();
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true } permission || (edit && !permission.CanEdit))
            return Forbid();
        if (kind == "enforcement" && !await CanReadProceedingsAsync(ct)) return Forbid();
        return await _db.ClientCases.ApplyClientCaseVisibility(access.Visibility).AnyAsync(c => c.Id == caseId, ct)
            ? null : NotFound();
    }

    private Task<bool> CanReadProceedingsAsync(CancellationToken ct)
        => _db.HasApprovedUserSectionPermissionAsync(User, RolePermissionCatalog.Payments, p => p.CanView, ct);

    private IQueryable<CaseJournalRevision> JournalRows(int id, string kind)
        => _db.CaseJournalRevisions.AsNoTracking()
            .Where(row => row.Entry.ClientCaseId == id && row.Entry.Kind == kind);

    [HttpGet("{id:int}/journals/{kind}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<JournalPage>> GetCaseJournal(
        int id, string kind, [FromQuery] int page = 1, [FromQuery] int pageSize = 20,
        [FromQuery] string? search = null, [FromQuery] string? status = null, [FromQuery] string? direction = null,
        [FromQuery] int? entryId = null, [FromQuery] string order = "desc",
        [FromQuery] bool allEvents = false, CancellationToken ct = default)
    {
        if (await RequireJournalAccessAsync(id, kind, false, ct) is { } denied) return denied;
        if (pageSize is < 1 or > 50 || page < 1 || (long)page * pageSize > int.MaxValue
            || entryId is <= 0 || order is not ("asc" or "desc") || search is { Length: > 100 }
            || (allEvents && (kind != "enforcement" || entryId.HasValue))
            || search?.Contains('\0') == true || (status != null && !IsJournalStatus(kind, status))
            || (direction != null && (kind != "postal" || direction is not ("incoming" or "outgoing" or "unspecified"))))
            return BadRequest(new { message = "Проверьте параметры поиска и номер страницы журнала." });

        var query = JournalRows(id, kind);
        if (entryId.HasValue)
            query = query.Where(row => row.EntryId == entryId);
        else if (!allEvents)
            query = query.Where(row => row.Version == row.Entry.CurrentVersion);
        if (NormalizeOptional(search)?.ToUpperInvariant() is { } term)
        {
            var number = string.Concat(term.Where(ch => !char.IsWhiteSpace(ch)));
            if (kind == "enforcement") number = NormalizeProceedingSearch(number);
            var aliases = kind == "enforcement" ? ProceedingAliases(number) : Array.Empty<string>();
            if (aliases.Length > 0)
            {
                // A full proceeding number identifies the entry. Another entry may
                // mention it in a note or have a longer number with the same suffix.
                query = query.Where(row => !string.IsNullOrWhiteSpace(row.ProceedingNumber)
                    && row.Entry.NumberKey != null && aliases.Contains(row.Entry.NumberKey));
            }
            else
            {
                // Older untracked revisions must not match a tracking number supplied later.
                query = query.Where(row => row.SearchText.Contains(term) ||
                    ((row.TrackingNumber != null || row.ProceedingNumber != null)
                        && row.Entry.NumberKey != null && row.Entry.NumberKey.Contains(number)));
            }
        }
        if (kind == "postal" && status != null && PostalStatuses.Active.Contains(status))
        {
            var paused = PostalStatuses.PausedCode(status);
            query = query.Where(row => row.Status == status || row.Status == paused);
        }
        else if (status != null) query = query.Where(row => row.Status == status);
        if (direction != null) query = query.Where(row => row.Direction == direction);

        var total = await query.CountAsync(ct);
        var ordered = entryId.HasValue
            ? query.OrderByDescending(row => row.Version)
            : order == "asc"
                ? query.OrderBy(row => row.OccurredAt).ThenBy(row => row.Id)
                : query.OrderByDescending(row => row.OccurredAt).ThenByDescending(row => row.Id);
        var offset = (page - 1) * pageSize;
        var items = await ordered.Skip(offset).Take(pageSize)
            .Select(row => JournalResult(row, row.Document != null && row.Document.ClientCaseId == id
                ? row.Document.OriginalFileName : null))
            .ToListAsync(ct);
        // Между подсчётом и выборкой могла появиться ещё одна запись.
        if (items.Count > 0) total = Math.Max(total, offset + items.Count);
        var available = kind == "postal" && _postalTracking?.Value.IsConfigured == true;
        return Ok(new JournalPage(items, total, page, pageSize, allEvents, available));
    }

    private const string ProceedingSeparators = "-‐‑‒–—−";

    private static string NormalizeProceedingSearch(string value)
    {
        var number = value.TrimStart('№');
        if (number.Length == 0 || !char.IsAsciiDigit(number[0])) return value;
        foreach (var separator in ProceedingSeparators) number = number.Replace(separator, '-');
        return number;
    }

    // Older keys kept the optional sign and original dash. Match a bounded set
    // of exact variants without changing history or treating a partial number as unique.
    private static string[] ProceedingAliases(string number)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(number, @"\A[0-9]+/[0-9]{2}/[0-9]{5}-ИП\z"))
            return [];
        return ProceedingSeparators.SelectMany(separator =>
        {
            var key = number.Replace('-', separator);
            return new[] { key, "№" + key };
        }).ToArray();
    }

    [HttpPost("{id:int}/journals/{kind}")]
    [ProducesResponseType<JournalRow>(StatusCodes.Status200OK)]
    public async Task<IActionResult> SaveCaseJournal(
        int id, string kind, [FromBody] JournalCommand? request, CancellationToken ct = default)
    {
        if (kind is not ("postal" or "enforcement")) return NotFound();
        if (User.GetUserId() is not int authorId) return Unauthorized();
        if (request == null) return BadRequest(new { message = "Заполните запись журнала." });
        var command = request.Normalize();
        if (command.Error(kind) is { } error) return BadRequest(new { message = error });

        // Управляемое хранилище может быть удалённым. Проверяем файл до захвата блокировок дела.
        ClientCaseDocument? verified = null;
        if (command.DocumentId is int documentId)
        {
            if (await RequireJournalAccessAsync(id, kind, true, ct) is { } denied) return denied;
            if (!await JournalRows(id, kind).AnyAsync(row => row.OperationId == command.OperationId && row.AuthorId == authorId, ct))
            {
                verified = await _db.ClientCaseDocuments.AsNoTracking()
                    .SingleOrDefaultAsync(item => item.Id == documentId && item.ClientCaseId == id, ct);
                if (verified == null || !await JournalDocumentAvailableAsync(verified, ct))
                    return BadRequest(new { message = "Выберите доступный документ этого дела." });
            }
        }

        return await CaseEditTransaction.RunRelatedAsync(_db, User, id, async (_, _) =>
        {
            if (kind == "enforcement" && !await CanReadProceedingsAsync(ct)) return Forbid();
            return await AppendJournalRevisionAsync(id, kind, command, authorId, verified, ct);
        }, ct);
    }

    private async Task<IActionResult> AppendJournalRevisionAsync(int id, string kind, JournalCommand command,
        int authorId, ClientCaseDocument? verified, CancellationToken ct)
    {
        var revision = command.ToRevision(authorId, User.GetDisplayName());
        // Проверяем повтор до проверки версии. Между первой записью и повтором журнал мог измениться.
        if (await ReplayAsync() is { } replay) return replay;

        if (command.DocumentId is int documentId)
        {
            await PinCourtComplaintDocumentAsync(id, documentId, ct);
            if (verified == null || !await _db.ClientCaseDocuments.AsNoTracking().AnyAsync(item =>
                item.Id == documentId && item.ClientCaseId == id && item.Version == verified.Version &&
                item.StoragePath == verified.StoragePath && item.OriginalFileName == verified.OriginalFileName &&
                item.ContentType == verified.ContentType, ct))
                return Conflict(new { message = "Документ изменился. Выберите его заново." });
        }

        var numberKey = command.NumberKey;
        if (kind == "enforcement" && numberKey != null)
        {
            var normalized = NormalizeProceedingSearch(numberKey);
            var aliases = ProceedingAliases(normalized);
            if (aliases.Length > 0)
            {
                if (command.EntryId == null && await _db.CaseJournalEntries.AsNoTracking().AnyAsync(entry =>
                    entry.ClientCaseId == id && entry.Kind == kind && entry.NumberKey != null
                        && aliases.Contains(entry.NumberKey), ct))
                    return await ConflictOrReplayAsync();

                // Keep the submitted text and request hash, use the canonical key
                // for concurrent inserts protected by the existing unique index.
                numberKey = normalized;
            }
        }

        string? previousStatus = null;
        if (command.EntryId is int entryId)
        {
            var current = await JournalRows(id, kind).AsTracking()
                .Where(row => row.EntryId == entryId && row.Version == row.Entry.CurrentVersion)
                .Select(row => new { row.Entry, row.OccurredAt, row.Status }).SingleOrDefaultAsync(ct);
            if (current == null) return NotFound();
            if (current.Entry.CurrentVersion != command.ExpectedVersion) return await ConflictOrReplayAsync();
            previousStatus = PostalStatuses.DisplayStatus(current.Status);
            var wasPaused = PostalStatuses.IsPaused(current.Status);
            if (command.TrackingPaused.HasValue &&
                (command.Status != previousStatus || command.TrackingPaused.Value == wasPaused))
                return BadRequest(new { message = "Обновите журнал и проверьте текущий режим отслеживания." });

            if (kind == "postal" && PostalStatuses.IsTracked(previousStatus) && command.Status == previousStatus)
            {
                revision.OccurredAt = current.OccurredAt;
                if (command.TrackingPaused ?? wasPaused)
                    revision.Status = PostalStatuses.PausedCode(previousStatus);
            }
            else if (command.OccurredAt < current.OccurredAt)
                return BadRequest(new { message = "Новое событие не может быть раньше предыдущего." });
            if (current.Entry.NumberKey != null && current.Entry.NumberKey != command.NumberKey
                && current.Entry.NumberKey != numberKey)
                return BadRequest(new { message = "Номер зарегистрированной записи нельзя заменить. Создайте отдельную запись." });

            revision.Entry = current.Entry;
        }
        else
        {
            revision.Entry = new CaseJournalEntry { ClientCaseId = id, Kind = kind };
        }

        // Only the polling service can claim a carrier event. A person can correct the
        // details of an existing event or opt in/out without forging a delivery.
        if (kind == "postal" && command.Status != previousStatus
            && (PostalStatuses.IsCarrierStatus(command.Status)
                || (command.Status == "tracking" && PostalStatuses.IsCarrierStatus(previousStatus))))
            return BadRequest(new { message = "Этот статус может установить только Почта России." });

        revision.Entry.NumberKey ??= numberKey;
        revision.Entry.CurrentVersion = revision.Version;
        _db.CaseJournalRevisions.Add(revision);
        try
        {
            // Указатель текущей версии, уникальные ключи и снимок фиксируются одной транзакцией EF.
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException exception) when (exception is DbUpdateConcurrencyException ||
            exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation }
                or SqliteException { SqliteExtendedErrorCode: 2067 or 1555 })
        {
            return await ConflictOrReplayAsync();
        }
        catch (DbUpdateException exception) when (
            exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.ForeignKeyViolation }
                or SqliteException { SqliteExtendedErrorCode: 787 })
        {
            return Conflict(new { message = "Дело или документ изменились. Обновите журнал." });
        }
        if (kind == "postal" && previousStatus != null && previousStatus != command.Status
            && command.Status != "tracking" && _notificationService != null)
            await _notificationService.NotifyPostalStatusAsync(id, revision.Id, ct);

        return Ok(JournalResult(revision, verified?.OriginalFileName));

        async Task<ActionResult?> ReplayAsync()
        {
            var saved = await JournalRows(id, kind)
                .Where(row => row.OperationId == command.OperationId && row.AuthorId == authorId)
                .Select(row => new
                {
                    Row = row,
                    DocumentName = row.Document != null && row.Document.ClientCaseId == id
                        ? row.Document.OriginalFileName : null
                }).SingleOrDefaultAsync(ct);
            if (saved == null) return null;
            return saved.Row.RequestHash == revision.RequestHash
                ? Ok(JournalResult(saved.Row, saved.DocumentName))
                : Conflict(new { message = "Эта операция уже выполнена с другими данными. Обновите журнал." });
        }

        async Task<ActionResult> ConflictOrReplayAsync() => await ReplayAsync() ??
            Conflict(new { message = "Запись с таким номером уже существует или была изменена. Сверьте данные с журналом." });
    }

    private async Task<bool> JournalDocumentAvailableAsync(ClientCaseDocument document, CancellationToken ct)
    {
        if (_productStorageReader == null) return IsCaseDocumentAvailable(document);
        var result = await _productStorageReader.OpenReadAsync(LegacyStorageSources.CaseDocuments, document.Id,
            document.OriginalFileName, document.ContentType, ct);
        if (result.Status == ProductStorageReadStatus.Legacy) return IsCaseDocumentAvailable(document);
        if (result.File == null) return false;
        await result.File.DisposeAsync();
        return result.Status == ProductStorageReadStatus.Available;
    }
}
