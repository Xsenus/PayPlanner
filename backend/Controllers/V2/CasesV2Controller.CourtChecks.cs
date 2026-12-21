using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.LegalIntegrations.Models;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private async Task<bool> HasCurrentCourtCheckActorAsync(CancellationToken ct)
    {
        var userId = User.GetUserId();
        if (User.Identity?.IsAuthenticated != true || userId is not > 0
            || !AuthSessionClaims.TryGetTokenVersion(User, out var tokenVersion)) return false;
        return await _db.Users.AsNoTracking().AnyAsync(user => user.Id == userId.Value
            && user.IsActive && user.IsApproved && user.AuthTokenVersion == tokenVersion, ct);
    }

    private Task<IActionResult> WithCurrentCourtCheckAsync(int id, CourtCheckSource expectedSource,
        Func<ClientCase, Task<IActionResult>> write, CancellationToken ct, Action? beforeCommit = null, bool relatedInstance = false)
        => CaseEditTransaction.RunAsync(_db, User, id, async (clientCase, _) =>
        {
            if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
            if (User.Identity?.AuthenticationType == "CourtSyncScheduler" && !IsScheduledCourtCheckAllowed(clientCase))
                return Conflict(new { message = "Автоматическая проверка этого дела остановлена." });
            var source = CourtCheckSource.Capture(clientCase);
            if (relatedInstance ? !source.SameBinding(expectedSource) : source != expectedSource)
                return Conflict(new { message = "Судебная привязка или результат проверки изменились. Обновите дело перед повторной проверкой." });
            return await write(clientCase);
        }, ct, beforeCommit);

    // The court can change an event without changing the case or its binding. Compare
    // persisted values before accepting a response, including the interval between
    // committing events/tasks and publishing documents. Never lock across HTTP.
    private sealed record CourtEventRevision(int Id, DateTime? UpdatedAt, DateTime? CheckedAt,
        DateTime ScheduledAt, bool AllDay, string Status, string Room, string Instance, string? ExternalKey,
        string Type, string SourceType, string SourceUrl);

    private Task<CourtEventRevision[]> ReadCourtEventRevisionsAsync(int id, CancellationToken ct, string? instance = null)
        => _db.ClientCaseCourtEvents.AsNoTracking().Where(e => e.ClientCaseId == id
                && (instance == null || e.CourtInstance == instance))
            .OrderBy(e => e.Id)
            .Select(e => new CourtEventRevision(e.Id, e.UpdatedAt, e.SourceCheckedAt,
                e.ScheduledAt, e.AllDay, e.MovementStatus, e.Courtroom, e.CourtInstance, e.ExternalKey,
                e.EventType, e.SourceType, e.SourceUrl))
            .ToArrayAsync(ct);

    private async Task<bool> HaveCurrentCourtEventsAsync(int id, CourtEventRevision[] expected, CancellationToken ct,
        string? instance = null, string? primaryUrl = null)
    {
        // Imported rows from a different court URL cannot be fallback matches for this card.
        // Keep manual and unbound rows in the comparison: the importer can still match them.
        bool Relevant(CourtEventRevision row) => string.IsNullOrWhiteSpace(primaryUrl)
            || !string.Equals(row.SourceType, "sudrf", StringComparison.OrdinalIgnoreCase)
            || !ConflictingCourtSyncIdentity(row.SourceUrl, primaryUrl);
        var current = await ReadCourtEventRevisionsAsync(id, ct, instance);
        return expected.Where(Relevant).SequenceEqual(current.Where(Relevant));
    }

    private const string ReviewHearingMessage =
        "Сведения о будущем заседании требуют подтверждения. Сверьте их с сайтом суда и запустите ручную проверку в деле.";

    // This source has no ordered snapshot version. A missing future hearing or a reappearing
    // withdrawn date may be a partial page or a legitimate change. Do not guess in the background.
    private async Task<bool> NeedsHearingReviewAsync(CourtEventRevision[] events, SudrfCourtCaseData data,
        DateTime now, CancellationToken ct, bool instanceOnly = false)
    {
        if (User.Identity?.AuthenticationType != "CourtSyncScheduler"
            || !(await CourtTaskSettings.LoadAsync(_db, ct)).ProtectScheduledHearings) return false;
        var future = events.Where(e => e.Type == CourtSyncNormalization.EventTypes.Hearing
            && e.SourceType == "sudrf" && !string.IsNullOrWhiteSpace(e.ExternalKey)
            && string.Equals(e.SourceUrl, data.SourceUrl, StringComparison.OrdinalIgnoreCase)
            && (e.AllDay ? e.ScheduledAt.Date >= now.Date : e.ScheduledAt > now)).ToArray();
        if (future.Length == 0) return false;
        var incoming = data.MovementEvents.Where(m => m.ScheduledAt.HasValue && !string.IsNullOrWhiteSpace(m.Title))
            .ToLookup(m => BuildSudrfCourtEventExternalKey(data, m.ScheduledAt!.Value,
                Truncate(NormalizeOptional(m.Title) ?? "Движение дела", 200)), StringComparer.Ordinal);
        foreach (var item in future)
        {
            var rows = incoming[item.ExternalKey!];
            // Linked checks do not archive absent events.
            if (!instanceOnly && item.Status == "scheduled" && !rows.Any()) return true;
            if (item.Status is "cancelled" or "archived" or "postponed"
                && rows.Any(m => ResolveSudrfCourtMovementStatus(m, ResolveSudrfCourtEventType(m)) == "scheduled"))
                return true;
        }
        return false;
    }

    private sealed record CourtSyncCaseState(
        string JudgeName, string Courtroom, string Claimant, string Defendant, string ThirdParties, string Representatives,
        DateTime? NextHearingAt, DateTime? CourtDecisionAt, DateTime? AppealDeadlineAt, DateTime? CassationDeadlineAt,
        DateTime? NextHearingConfirmedForAt, DateTime? NextHearingConfirmedAt, int? NextHearingConfirmedByUserId,
        string NextHearingConfirmedByName)
    {
        public static CourtSyncCaseState Capture(ClientCase clientCase) => new(
            clientCase.JudgeName, clientCase.Courtroom, clientCase.Claimant, clientCase.Defendant, clientCase.ThirdParties, clientCase.Representatives,
            clientCase.NextHearingAt, clientCase.CourtDecisionAt, clientCase.AppealDeadlineAt, clientCase.CassationDeadlineAt,
            clientCase.NextHearingConfirmedForAt, clientCase.NextHearingConfirmedAt, clientCase.NextHearingConfirmedByUserId,
            clientCase.NextHearingConfirmedByName);
    }

    private sealed record CourtSyncPrepared(ClientCase Case, Func<Task<CourtSyncApplyResult>> CompleteAsync, CourtPublicationPlan? Changes);

    private static bool HasCaseCourtSourceBinding(ClientCase clientCase)
        => !string.IsNullOrWhiteSpace(clientCase.CourtCaseNumber)
            || !string.IsNullOrWhiteSpace(clientCase.JudicialUid)
            || !string.IsNullOrWhiteSpace(clientCase.CourtUrl);

    private IQueryable<ClientCaseCourtInstance> StoredCourtSourceBindings(int caseId)
        => _db.ClientCaseCourtInstances.AsNoTracking().Where(instance => instance.ClientCaseId == caseId
            && (!string.IsNullOrWhiteSpace(instance.CourtCaseNumber)
                || !string.IsNullOrWhiteSpace(instance.JudicialUid)
                || !string.IsNullOrWhiteSpace(instance.CourtUrl)));

    private async Task<ActionResult<ClientCaseCourtSyncRunDto>> RecordCourtCheckAsync(
        int id, CourtCheckSource expectedSource, DateTime checkedAt, string actorName,
        bool manualOnly, string manualCommentSuffix, CancellationToken ct,
        string? failureReason = null, string? providerName = null, CourtEventRevision[]? expectedEvents = null,
        CourtSyncCaseState? expectedFields = null)
    {
        ClientCase? recordedCase = null;
        string? recordedFailureMessage = null;
        var result = await WithCurrentCourtCheckAsync(id, expectedSource, async clientCase =>
        {
            if ((expectedFields is not null && CourtSyncCaseState.Capture(clientCase) != expectedFields)
                || (expectedEvents is not null && !await HaveCurrentCourtEventsAsync(id, expectedEvents, ct, primaryUrl: expectedSource.CourtUrl)))
                return Conflict(new { message = "Судебные события изменились. Повторите проверку." });
            var hasCaseBinding = HasCaseCourtSourceBinding(clientCase);
            List<string> instanceSourceUrls = [];
            if (!hasCaseBinding && failureReason is null)
            {
                instanceSourceUrls = await StoredCourtSourceBindings(id)
                    .Select(instance => instance.CourtUrl)
                    .Take(2)
                    .ToListAsync(ct);
            }
            var hasCourtBinding = hasCaseBinding || instanceSourceUrls.Count > 0;
            string status;
            string message;
            if (failureReason is not null)
            {
                status = "external-sync-error";
                message = $"Проверка судебного источника не выполнена: {failureReason} Проверьте ссылку на карточку дела суда и повторите попытку.";
                MarkCourtSyncFailure(clientCase, checkedAt, failureReason);
                recordedFailureMessage = message;
            }
            else if (!hasCourtBinding && !manualOnly)
            {
                status = "binding-required";
                message = "Ручная проверка судебного источника не выполнена: в деле не указан номер дела в суде или ссылка на первоисточник.";
            }
            else if (!hasCaseBinding && instanceSourceUrls.Count > 0 && !manualOnly)
            {
                status = "manual-check-recorded";
                var sourceUrl = instanceSourceUrls.Count == 1 ? instanceSourceUrls[0] : null;
                var isUnavailableKadArbitr = ResolveCourtSyncJournalProvider(sourceUrl).Key == "kadArbitr"
                    && ResolveCourtSyncProvider(sourceUrl) is not ICourtSyncCaseReader;
                message = isUnavailableKadArbitr
                    ? "Попытка проверки судебного источника зафиксирована: в судебной инстанции сохранена ссылка на КАД Арбитр. Автоматическая загрузка из КАД Арбитр пока недоступна. Откройте ссылку в инстанции, чтобы внести сведения вручную."
                    : "Попытка проверки судебного источника зафиксирована: судебные реквизиты сохранены в инстанции. Откройте её, чтобы проверить источник вручную.";
            }
            else
            {
                status = "manual-check-recorded";
                message = manualOnly
                    ? $"Ручная проверка судебного источника зафиксирована без автоматического обновления. Суд: {FormatCaseTextValue(clientCase.CourtName)}; № в суде: {FormatCaseTextValue(clientCase.CourtCaseNumber)}.{manualCommentSuffix}"
                    : string.IsNullOrWhiteSpace(clientCase.CourtUrl)
                        ? $"Ручная проверка судебного источника зафиксирована: для автоматического обновления добавьте ссылку на карточку дела суда. Суд: {FormatCaseTextValue(clientCase.CourtName)}; № в суде: {FormatCaseTextValue(clientCase.CourtCaseNumber)}.{manualCommentSuffix}"
                        : $"Ручная проверка судебного источника зафиксирована: выбранный источник пока не поддерживает автоматическое чтение карточки. Суд: {FormatCaseTextValue(clientCase.CourtName)}; № в суде: {FormatCaseTextValue(clientCase.CourtCaseNumber)}.{manualCommentSuffix}";
            }
            AppendCaseEvent(clientCase, $"{message} Инициатор: {actorName}.");
            await _db.SaveChangesAsync(ct);
            recordedCase = clientCase;
            return Ok(new ClientCaseCourtSyncRunDto
            {
                ClientCaseId = clientCase.Id,
                Status = status,
                HasCourtBinding = hasCourtBinding,
                Message = message,
                CheckedAt = checkedAt,
                CheckedByUserId = User.GetUserId(),
                CheckedByUserName = actorName,
                CourtName = clientCase.CourtName,
                CourtCaseNumber = clientCase.CourtCaseNumber,
                JudicialUid = clientCase.JudicialUid,
                CourtUrl = clientCase.CourtUrl,
            });
        }, ct);
        // Notifications may dispatch immediately and must observe the committed record.
        if (result is OkObjectResult && failureReason is not null)
            await NotifyCourtSyncFailedForCaseAsync(recordedCase!, providerName!, recordedFailureMessage!,
                User.GetUserId(), actorName, ct);
        return (ActionResult)result;
    }

    private sealed record CourtCheckSource(
        string CourtName, string CourtCaseNumber, string JudicialUid, string CourtUrl,
        DateTime? LastAttemptAt, DateTime? LastSuccessAt, DateTime? FailureStartedAt, string LastError)
    {
        public bool SameBinding(CourtCheckSource other)
            => CourtName == other.CourtName && CourtCaseNumber == other.CourtCaseNumber
                && JudicialUid == other.JudicialUid && CourtUrl == other.CourtUrl;

        public static CourtCheckSource Capture(ClientCase clientCase) => new(
            clientCase.CourtName, clientCase.CourtCaseNumber, clientCase.JudicialUid, clientCase.CourtUrl,
            clientCase.CourtSyncLastAttemptAt, clientCase.CourtSyncLastSuccessAt,
            clientCase.CourtSyncFailureStartedAt, clientCase.CourtSyncLastError);
    }
}
