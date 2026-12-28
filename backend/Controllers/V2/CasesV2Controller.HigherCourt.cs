using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.LegalIntegrations;
using PayPlanner.Api.Services.LegalIntegrations.Models;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    public sealed record RelatedCourtDraft(string? Courtroom, string? SecretaryName, string? Notes);

    private bool RequiresSeparateCourtBinding(ClientCase current, string instance, string url)
        => instance is "appeal" or "cassation" && current.CourtUrl != url
            && SudrfCourtSyncService.NormalizeUid(current.JudicialUid) is not null
            && ResolveCourtSyncProvider(current.CourtUrl) is SudrfCourtSyncProvider;

    private ConflictObjectResult SeparateCourtBindingRequired()
        => Conflict(new { message = "Основная карточка дела уже привязана. Проверьте сохранённые реквизиты инстанции и выполните поиск отдельной карточки по УИД." });

    // Existing notes and contacts can accompany an explicitly chosen card.
    // Never replace an existing link, court or conflicting case identity.
    private static bool CanFillRelatedCourt(CourtBindingInstanceState? row, string? uid, string? number, string? courtName)
        => row is null || (string.IsNullOrWhiteSpace(row.SourceUrl)
            && (string.IsNullOrWhiteSpace(row.JudicialUid) || SudrfCourtSyncService.NormalizeUid(row.JudicialUid) == SudrfCourtSyncService.NormalizeUid(uid))
            && (string.IsNullOrWhiteSpace(row.CaseNumber) || SameNormalizedCourtSyncText(row.CaseNumber, number))
            && (string.IsNullOrWhiteSpace(row.CourtName) && row.CourtId is null || SameNormalizedCourtSyncText(row.CourtName, courtName)));

    private sealed record CourtRelationship(CourtCheckSource Primary, CourtBindingInstanceState? Previous,
        CourtBindingInstanceState? Target)
    {
        public string? Uid => SudrfCourtSyncService.NormalizeUid(
            NormalizeOptional(Previous?.JudicialUid) ?? Primary.JudicialUid);

        public bool HasSource(string? source, string? uid) =>
            source is { Length: > 0 } && Previous?.SourceUrl == source && Uid is not null
            && Uid == SudrfCourtSyncService.NormalizeUid(uid)
            && (string.IsNullOrWhiteSpace(Primary.JudicialUid) || Uid == SudrfCourtSyncService.NormalizeUid(Primary.JudicialUid));
    }

    private async Task<CourtRelationship> ReadRelationshipAsync(ClientCase clientCase, string target, CancellationToken ct)
    {
        var rows = await _db.ClientCaseCourtInstances.AsNoTracking()
            .Where(row => row.ClientCaseId == clientCase.Id).ToListAsync(ct);
        var previous = rows.FirstOrDefault(row => row.Instance == (target == "appeal" ? "first" : "appeal"));
        if (target == "appeal" && rows.Count == 0)
            previous = BuildDefaultCourtInstance(clientCase, "first");
        return new(CourtCheckSource.Capture(clientCase), CourtBindingInstanceState.Capture(previous),
            CourtBindingInstanceState.Capture(rows.FirstOrDefault(row => row.Instance == target)));
    }

    private async Task<string?> ResolveReceivingSiteAsync(HigherCourtHint hint, CancellationToken ct)
    {
        if (hint.Links.Count > 0)
        {
            var cards = hint.Links.Where(SudrfCourtSyncService.IsRelatedCaseUrl).ToArray();
            if (cards.Length == 1) return cards[0];
            return hint.Links.Count == 1 ? hint.Links[0] : null;
        }
        if (hint.CourtNames is not [var court]) return null;
        var urls = await _db.ClientCaseCourts.AsNoTracking()
            .Where(row => row.IsActive && row.Instance == hint.Instance && row.Name == court)
            .Select(row => row.Url).Take(2).ToListAsync(ct);
        return urls is [var url] ? url : null;
    }

    private async Task<ActionResult> SuggestHigherCourtAsync(int id, CourtSyncCaseSearchRequest search,
        CourtSyncCaseSearchResult source, ClientCaseCourtSyncSearchResultDto preview, SudrfCourtSyncProvider provider, CancellationToken ct)
    {
        var hint = source.HigherCourt!;
        List<ClientCaseCourtSyncSearchResultDto> results = [preview];
        var admission = await CaseEditTransaction.RunAsync(_db, User, id, async (current, _) =>
        {
            if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
            if (!(await CourtTaskSettings.LoadAsync(_db, ct)).SuggestHigherCourt) return Ok(results);
            var state = await ReadRelationshipAsync(current, hint.Instance, ct);
            if (state.Target is not null || !state.HasSource(search.SourceUrl, source.JudicialUid)
                || state.Previous!.Instance != source.Instance || !provider.CanHandle(search.SourceUrl)
                || !Uri.TryCreate(search.SourceUrl, UriKind.Absolute, out var saved)
                || !Uri.TryCreate(source.SourceUrl, UriKind.Absolute, out var actual) || saved.IdnHost != actual.IdnHost
                || saved.Scheme != Uri.UriSchemeHttps || actual.Scheme != Uri.UriSchemeHttps
                || !string.IsNullOrWhiteSpace(state.Previous.CaseNumber)
                    && !SameNormalizedCourtSyncText(state.Previous.CaseNumber, source.CaseNumber))
                return Ok(results);
            var site = await ResolveReceivingSiteAsync(hint, ct);
            if (site is null || !provider.CanHandle(site) || !site.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                preview.HigherCourtMessage = "В карточке есть сведения об обжаловании. Выберите сайт принимающего суда для поиска по УИД.";
                return Ok(results);
            }
            return Ok((state, site));
        }, ct);
        if (admission is not OkObjectResult { Value: ValueTuple<CourtRelationship, string> plan }) return (ActionResult)admission;
        var (expected, website) = plan;
        IReadOnlyList<SudrfCourtCaseData> matches;
        try
        {
            matches = await provider.FindHigherCourtAsync(website, expected.Uid!, hint.Instance, ct);
        }
        catch (SudrfCourtSyncException ex)
        {
            preview.HigherCourtMessage = ex.Message;
            matches = [];
        }
        ct.ThrowIfCancellationRequested();
        return (ActionResult)await WithCurrentCourtCheckAsync(id, expected.Primary, async current =>
        {
            if (await ReadRelationshipAsync(current, hint.Instance, ct) != expected
                || !(await CourtTaskSettings.LoadAsync(_db, ct)).SuggestHigherCourt
                || await ResolveReceivingSiteAsync(hint, ct) != website) return CourtLinkChanged();
            foreach (var card in matches)
            {
                if (card.SourceUrl == source.SourceUrl || card.SourceUrl == current.CourtUrl
                    || !MatchesLowerCourt(card, expected.Previous)) continue;
                results.Add(MapCourtSyncSearchResult(current, null, provider.MapSearchResult(card), search.SourceUrl));
            }
            preview.HigherCourtMessage ??= results.Count > 1
                ? "Ниже показаны связанные карточки с тем же УИД. Проверьте номер и суд перед привязкой."
                : "Принимающий суд пока не подтвердил карточку с тем же УИД и инстанцией. Можно повторить поиск вручную.";
            return Ok(results);
        }, ct);
    }

    private static bool MatchesLowerCourt(SudrfCourtCaseData data, CourtBindingInstanceState? previous)
        => data.Instance != "appeal" || string.IsNullOrWhiteSpace(data.LowerCourtCaseNumber)
            || string.IsNullOrWhiteSpace(previous?.CaseNumber)
            || SameNormalizedCourtSyncText(data.LowerCourtCaseNumber, previous.CaseNumber);

    private sealed record RelatedCourtPlan(CourtRelationship State, string Number, string Url, string Uid);
    private sealed record RelatedCourtAccepted(CourtSyncPrepared Prepared, ClientCaseCourtInstanceDto Instance);
    private sealed record RelatedCourtFailure(ClientCase NotificationCase, string Summary, string Reason);

    // Confirmation and subsequent checks share the same identity checks. Never
    // use the regular binding fallback that persists a link after a read error.
    private async Task<ActionResult> SyncRelatedCourtAsync(int id, string? instance, ClientCaseCourtSyncBindRequest? bind, CancellationToken ct)
    {
        if (instance is not ("appeal" or "cassation")) return BadRequest(new { message = "Проверьте инстанцию." });
        var scheduled = User.Identity?.AuthenticationType == "CourtSyncScheduler";
        var admission = await CaseEditTransaction.RunAsync(_db, User, id, async (current, _) =>
        {
            if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
            if (scheduled && (!IsScheduledCourtCheckAllowed(current) || !(await CourtTaskSettings.LoadAsync(_db, ct)).SyncLinkedInstances))
                return CourtLinkChanged();
            var state = await ReadRelationshipAsync(current, instance, ct);
            if (bind is not null && (!bind.ConfirmDifferences || bind.ProviderKey != "sudrf" || bind.SourceType != "sudrf"
                || state.Target?.Id != bind.ExpectedRelatedInstanceId
                || !CanFillRelatedCourt(state.Target, bind.JudicialUid, bind.CourtCaseNumber, bind.CourtName)
                || (state.Target is not null && bind.RelatedDraft is not null)
                || !state.HasSource(bind.RelatedSourceUrl, bind.JudicialUid)
                || ResolveCourtSyncProvider(bind.RelatedSourceUrl) is not SudrfCourtSyncProvider
                || bind.SourceUrl == bind.RelatedSourceUrl)) return CourtLinkChanged();
            if (bind?.RelatedDraft is { Courtroom.Length: > 120 } or { SecretaryName.Length: > 200 } or { Notes.Length: > 1000 })
                return BadRequest(new { message = "Сократите зал до 120 символов, секретаря до 200 и заметку до 1000 символов." });

            var number = bind?.CourtCaseNumber ?? state.Target?.CaseNumber;
            var url = bind?.SourceUrl ?? state.Target?.SourceUrl;
            var uid = bind?.JudicialUid ?? state.Target?.JudicialUid;
            var primaryUid = NormalizeOptional(current.JudicialUid) ?? state.Uid;
            if (state.Previous is { JudicialUid.Length: > 0 } && state.Uid != SudrfCourtSyncService.NormalizeUid(uid))
                return CourtLinkChanged();
            if (!SudrfCourtSyncService.CanSyncRelated(current.CourtUrl, primaryUid, instance, url, uid, number))
                return CourtLinkChanged();
            return Ok(new RelatedCourtPlan(state, number!, url!, SudrfCourtSyncService.NormalizeUid(uid)!));
        }, ct);
        if (admission is not OkObjectResult { Value: RelatedCourtPlan plan }) return (ActionResult)admission;
        if (ResolveCourtSyncProvider(plan.Url) is not SudrfCourtSyncProvider provider)
            return BadRequest(new { message = "Указанный суд не поддерживает проверку связанной карточки." });

        var expectedEvents = await ReadCourtEventRevisionsAsync(id, ct, instance);
        SudrfCourtCaseData? data;
        var readFailed = false;
        try
        {
            var cards = await provider.FindHigherCourtAsync(plan.Url, plan.Uid, instance, ct);
            data = cards is [var confirmed] ? confirmed : null;
        }
        catch (SudrfCourtSyncException)
        {
            readFailed = true;
            data = null;
        }
        ct.ThrowIfCancellationRequested();
        var actor = User.GetDisplayName();
        var now = DateTime.UtcNow;
        var label = ResolveCourtInstanceLabel(instance);
        var accepted = await WithCurrentCourtCheckAsync(id, plan.State.Primary, async current =>
        {
            if (scheduled && !(await CourtTaskSettings.LoadAsync(_db, ct)).SyncLinkedInstances) return CourtLinkChanged();
            // A completed primary check changes its technical timestamps, not this card.
            var relationship = await ReadRelationshipAsync(current, instance, ct);
            if (!relationship.Primary.SameBinding(plan.State.Primary)
                || relationship.Previous != plan.State.Previous || relationship.Target != plan.State.Target
                || !await HaveCurrentCourtEventsAsync(id, expectedEvents, ct, instance)) return CourtLinkChanged();

            async Task<IActionResult> SourceFailureAsync(string reason)
            {
                if (!scheduled || bind is not null || relationship.Target is not { } target)
                    return Conflict(new { message = reason });

                // The notification key includes the summary. Keep it stable across retries and distinct per instance.
                var summary = $"Проверка судебного источника по инстанции «{label}» не выполнена. {reason}";
                AppendCaseEvent(current, $"{summary} Инициатор: {actor}.");
                await _db.SaveChangesAsync(ct);
                // Render the linked court in the existing template without overwriting the primary binding or its health.
                var notificationCase = new ClientCase
                {
                    Id = current.Id,
                    Title = current.Title,
                    CaseNumber = current.CaseNumber,
                    Stage = current.Stage,
                    CaseType = current.CaseType,
                    CourtName = target.CourtName,
                    CourtCaseNumber = target.CaseNumber,
                    JudgeName = target.JudgeName,
                };
                return Ok(new RelatedCourtFailure(notificationCase, summary, reason));
            }

            if (readFailed && scheduled && bind is null)
                return await SourceFailureAsync("Не удалось прочитать карточку суда. Повторите проверку в разделе «Суд».");
            if (data is null || data.SourceUrl != plan.Url || !SameNormalizedCourtSyncText(plan.Number, data.CaseNumber)
                || !MatchesLowerCourt(data, plan.State.Previous)
                || bind is not null && (bind.CourtName != data.CourtName || (bind.JudgeName ?? "") != data.JudgeName))
                return await SourceFailureAsync("Суд не подтвердил УИД, инстанцию или реквизиты карточки. Повторите поиск и проверьте данные.");

            if (await NeedsHearingReviewAsync(expectedEvents, data, now, ct, instanceOnly: true))
                return await SourceFailureAsync(ReviewHearingMessage);
            if (bind is not null && plan.State.Previous is { Id: 0 })
                await EnsureCourtInstanceAsync(current, "first", User.GetUserId(), actor, ct);
            var row = await LoadCourtBindingInstanceAsync(id, instance, ct);
            if (CourtBindingInstanceState.Capture(row) != plan.State.Target) return CourtLinkChanged();
            if (bind?.RelatedDraft is { } draft)
            {
                // The empty target and its draft are committed in the same transaction as the verified link.
                if (row is not null) return CourtLinkChanged();
                row = await EnsureCourtInstanceAsync(current, instance, User.GetUserId(), actor, ct);
                row.Courtroom = draft.Courtroom?.Trim() ?? "";
                row.SecretaryName = draft.SecretaryName?.Trim() ?? "";
                row.Notes = draft.Notes?.Trim() ?? "";
            }
            var action = bind is null ? "Проверена" : "Привязана";
            AppendCaseEvent(current, $"{action} связанная судебная карточка «{label}». Автор: {actor}.");
            _db.SetAuditReason($"{action} связанная судебная карточка «{label}».");
            var zone = await ResolveCourtSyncSourceTimeZoneAsync(current, ct);
            var prepared = await PrepareSudrfCourtSyncAsync(current, data, zone, actor, now, ct, instanceOnly: true);
            row ??= await LoadCourtBindingInstanceAsync(id, instance, ct);
            if (row is null) return CourtLinkChanged();
            await LoadCourtBindingComplaintsAsync(row, ct);
            return Ok(new RelatedCourtAccepted(prepared, MapCourtInstance(row)));
        }, ct, relatedInstance: true);
        // Only a committed source failure warrants a notification. A stale binding or lease conflict does not.
        if (accepted is OkObjectResult { Value: RelatedCourtFailure failure })
        {
            await NotifyCourtSyncFailedForCaseAsync(failure.NotificationCase, provider.Label, failure.Summary,
                User.GetUserId(), actor, ct);
            return Conflict(new { message = failure.Reason });
        }
        if (accepted is not OkObjectResult { Value: RelatedCourtAccepted applied }) return (ActionResult)accepted;
        var result = await applied.Prepared.CompleteAsync();
        var clientCase = applied.Prepared.Case;
        if (bind is not null)
            return Ok(new ClientCaseCourtSyncBindingDto
            {
                ClientCaseId = id,
                Instance = instance,
                ProviderKey = provider.Key,
                SourceType = provider.SourceType,
                CourtName = clientCase.CourtName,
                CourtCaseNumber = clientCase.CourtCaseNumber,
                JudicialUid = clientCase.JudicialUid,
                CourtUrl = clientCase.CourtUrl,
                CourtInstance = applied.Instance,
                Message = $"Карточка «{label}» привязана. Основная ссылка и стадия дела сохранены.",
                SyncedFromExternalSource = true,
                UpdatedFields = result.ChangedFields,
                CreatedCourtEvents = result.CreatedCourtEvents,
                UpdatedCourtEvents = result.UpdatedCourtEvents,
                NewItems = result.NewItems,
                ChangedItems = result.ChangedItems,
                ConflictItems = result.ConflictItems,
            });
        return Ok(new ClientCaseCourtSyncRunDto
        {
            HigherCourtInstance = !scheduled && data?.HigherCourt is { } hint
                && (await CourtTaskSettings.LoadAsync(_db, ct)).SuggestHigherCourt ? hint.Instance : null,
            ClientCaseId = id,
            Status = "external-sync-completed",
            HasCourtBinding = true,
            Message = $"Проверена инстанция «{label}». Новых событий: {result.CreatedCourtEvents}, обновлено: {result.UpdatedCourtEvents}.",
            CheckedAt = now,
            CheckedByUserId = User.GetUserId(),
            CheckedByUserName = actor,
            CourtName = applied.Instance.CourtName,
            CourtCaseNumber = plan.Number,
            JudicialUid = plan.Uid,
            CourtUrl = plan.Url,
            SyncedFromExternalSource = true,
            UpdatedFields = result.ChangedFields,
            CreatedCourtEvents = result.CreatedCourtEvents,
            UpdatedCourtEvents = result.UpdatedCourtEvents,
            NewItems = result.NewItems,
            ChangedItems = result.ChangedItems,
            ConflictItems = result.ConflictItems,
            NextHearingAt = clientCase.NextHearingAt
        });
    }
}
