using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.RegularExpressions;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.LegalIntegrations.Models;

namespace PayPlanner.Api.Services.LegalIntegrations;

public sealed partial class SudrfCourtSyncService : ISudrfCourtSyncService
{
    private static readonly CultureInfo RussianCulture = CultureInfo.GetCultureInfo("ru-RU");
    private readonly HttpClient _httpClient;
    private readonly ILogger<SudrfCourtSyncService> _logger;
    private readonly SudrfCourtRequestPolicy _requestPolicy;
    private readonly CourtSyncMetrics? _metrics;
    private readonly ConcurrentDictionary<string, Lazy<Task<SudrfCourtCaseData>>> _caseReads =
        new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, Lazy<Task<Uri?>>> _caseCardEndpoints =
        new(StringComparer.OrdinalIgnoreCase);

    static SudrfCourtSyncService()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
    }

    public SudrfCourtSyncService(
        HttpClient httpClient,
        ILogger<SudrfCourtSyncService> logger,
        SudrfCourtRequestPolicy? requestPolicy = null,
        CourtSyncMetrics? metrics = null)
    {
        _httpClient = httpClient;
        _logger = logger;
        _requestPolicy = requestPolicy ?? new SudrfCourtRequestPolicy();
        _metrics = metrics;
        _httpClient.Timeout = Timeout.InfiniteTimeSpan;
        _httpClient.DefaultRequestHeaders.UserAgent.Clear();
        _httpClient.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("PayPlanner", "1.0"));
        _httpClient.DefaultRequestHeaders.Accept.Clear();
        _httpClient.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("text/html"));
    }

    public bool CanHandle(string? sourceUrl)
        => TryCreateSudrfUri(sourceUrl, out _);

    public Task<SudrfCourtCaseData> FetchCaseAsync(string sourceUrl, CancellationToken ct, string? courtCaseNumber = null)
    {
        var cacheKey = $"{sourceUrl.Trim()}|{courtCaseNumber?.Trim()}";
        var candidate = new Lazy<Task<SudrfCourtCaseData>>(
            () => FetchCaseCoreAsync(sourceUrl, ct, courtCaseNumber),
            LazyThreadSafetyMode.ExecutionAndPublication);
        var cached = _caseReads.GetOrAdd(cacheKey, candidate);
        if (!ReferenceEquals(candidate, cached))
        {
            _metrics?.RecordDuplicateSkipped();
        }

        return cached.Value;
    }

    private async Task<SudrfCourtCaseData> FetchCaseCoreAsync(string sourceUrl, CancellationToken ct, string? courtCaseNumber)
    {
        if (!TryCreateSudrfUri(sourceUrl, out var uri))
        {
            throw new SudrfCourtSyncException("Автоматическая проверка поддерживает только ссылки на сайты sudrf.ru.");
        }

        try
        {
            var html = await ReadHtmlAsync(uri, ct);
            var data = ParseCaseHtml(html, uri);
            if (HasCaseCardData(data))
            {
                return data;
            }

            var linkedCardUri = ExtractCaseCardUri(html, uri, courtCaseNumber);
            if (linkedCardUri is not null && !UriEquals(linkedCardUri, uri))
            {
                var linkedHtml = await ReadHtmlAsync(linkedCardUri, ct);
                var linkedData = ParseCaseHtml(linkedHtml, linkedCardUri);
                if (HasCaseCardData(linkedData))
                {
                    return linkedData;
                }
            }

            if (string.IsNullOrWhiteSpace(courtCaseNumber))
            {
                throw new SudrfCourtSyncException("В карточке суда не удалось найти номер дела или движение дела. Для поиска укажите номер дела в суде или ссылку на найденную карточку.");
            }

            var resolvedCardUri = await FindCaseCardUriAsync(uri, courtCaseNumber, ct);
            if (resolvedCardUri is null)
            {
                throw new SudrfCourtSyncException($"На сайте суда не удалось найти карточку по номеру {courtCaseNumber}.");
            }

            var resolvedHtml = await ReadHtmlAsync(resolvedCardUri, ct);
            var resolvedData = ParseCaseHtml(resolvedHtml, resolvedCardUri);
            if (!HasCaseCardData(resolvedData))
            {
                throw new SudrfCourtSyncException("Найденная ссылка суда не содержит карточку дела.");
            }

            return resolvedData;
        }
        catch (SudrfCourtSyncException)
        {
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException ex)
        {
            LogSafeRequestFailure("timeout", uri, ex);
            throw new SudrfCourtSyncException("Сайт суда не ответил вовремя. Повторите синхронизацию позже.", ex);
        }
        catch (TimeoutException ex)
        {
            LogSafeRequestFailure("timeout", uri, ex);
            throw new SudrfCourtSyncException("Сайт суда не ответил вовремя. Повторите синхронизацию позже.", ex);
        }
        catch (CourtSyncCircuitOpenException ex)
        {
            _logger.LogWarning("SUDRF circuit is open until {RetryAtUtc}", ex.RetryAtUtc);
            throw new SudrfCourtSyncException("Сайт суда временно не проверяется после серии ошибок. Повторите синхронизацию позже.", ex);
        }
        catch (Exception ex)
        {
            LogSafeRequestFailure("failed", uri, ex);
            throw new SudrfCourtSyncException("Не удалось прочитать карточку дела на сайте суда.", ex);
        }
    }

    private void LogSafeRequestFailure(string outcome, Uri sourceUri, Exception exception)
    {
        _logger.LogWarning(
            "SUDRF court request {Outcome}. Host: {CourtHost}; error type: {ErrorType}.",
            outcome,
            sourceUri.IdnHost,
            exception.GetType().Name);
    }

    private async Task<string> ReadHtmlAsync(Uri uri, CancellationToken ct,
        IReadOnlyDictionary<string, string>? form = null, int redirects = 0)
    {
        using var response = await _requestPolicy.SendAsync(
            _httpClient,
            () => form is null ? new HttpRequestMessage(HttpMethod.Get, uri)
                : new HttpRequestMessage(HttpMethod.Post, uri) { Content = new FormUrlEncodedContent(form) },
            ct);
        if (response.StatusCode is (HttpStatusCode.MovedPermanently or HttpStatusCode.Found
            or HttpStatusCode.SeeOther or HttpStatusCode.TemporaryRedirect or HttpStatusCode.PermanentRedirect)
            && redirects < 3 && response.Headers.Location is { } location
            && Uri.TryCreate(uri, location, out var next)
            && string.Equals(next.IdnHost, uri.IdnHost, StringComparison.OrdinalIgnoreCase)
            && (next.Scheme == uri.Scheme || next.Scheme == Uri.UriSchemeHttps)
            && next.IsDefaultPort && next.UserInfo.Length == 0)
        {
            var resend = response.StatusCode is HttpStatusCode.TemporaryRedirect or HttpStatusCode.PermanentRedirect;
            response.Dispose();
            return await ReadHtmlAsync(next, ct, resend ? form : null, redirects + 1);
        }
        if (!response.IsSuccessStatusCode)
        {
            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                throw new SudrfCourtSyncException(
                    "Сайт суда временно ограничил частоту запросов (429). Повторите синхронизацию позже.");
            }

            throw new SudrfCourtSyncException($"Сайт суда вернул статус {(int)response.StatusCode}.");
        }

        var bytes = await response.Content.ReadAsByteArrayAsync(ct);
        var html = ResolveEncoding(response.Content.Headers.ContentType?.CharSet, bytes).GetString(bytes);
        if (IsCaptchaChallenge(html))
        {
            throw new SudrfCourtSyncException(
                "Сайт суда запросил проверку captcha. Автоматическая синхронизация временно недоступна; откройте карточку суда вручную и повторите попытку позже.");
        }

        return html;
    }

    private static bool IsCaptchaChallenge(string html)
    {
        if (string.IsNullOrWhiteSpace(html))
        {
            return false;
        }

        if (CaptchaFieldRegex().IsMatch(html))
        {
            return true;
        }

        var text = NormalizeText(html);
        return text.Contains("подтвердите, что вы не робот", StringComparison.OrdinalIgnoreCase)
            || text.Contains("введите код с картинки", StringComparison.OrdinalIgnoreCase)
            || text.Contains("введите символы с картинки", StringComparison.OrdinalIgnoreCase);
    }

    private async Task<Uri?> FindCaseCardUriAsync(Uri sourceUri, string courtCaseNumber, CancellationToken ct)
    {
        var cacheKey = BuildCaseCardEndpointCacheKey(sourceUri, courtCaseNumber);
        var candidate = new Lazy<Task<Uri?>>(
            () => FindCaseCardUriCoreAsync(sourceUri, courtCaseNumber, ct),
            LazyThreadSafetyMode.ExecutionAndPublication);
        var cached = _caseCardEndpoints.GetOrAdd(cacheKey, candidate);
        if (!ReferenceEquals(candidate, cached))
        {
            _metrics?.RecordDuplicateSkipped();
        }

        return await cached.Value;
    }

    private async Task<Uri?> FindCaseCardUriCoreAsync(Uri sourceUri, string courtCaseNumber, CancellationToken ct)
    {
        if (IsJudicialUid(courtCaseNumber))
        {
            foreach (var deloId in BuildDeloIdCandidates(sourceUri, courtCaseNumber))
            {
                var resultHtml = await GetJudicialUidSearchAsync(sourceUri, deloId, courtCaseNumber, ct);
                var cardUri = ExtractCaseCardUri(resultHtml, sourceUri, courtCaseNumber);
                if (cardUri is not null)
                {
                    return cardUri;
                }
            }

            foreach (var deloId in BuildDeloIdCandidates(sourceUri, courtCaseNumber))
            {
                var resultHtml = await PostCaseSearchAsync(sourceUri, deloId, courtCaseNumber, ct, searchByJudicialUid: true);
                var cardUri = ExtractCaseCardUri(resultHtml, sourceUri, courtCaseNumber);
                if (cardUri is not null)
                {
                    return cardUri;
                }
            }
        }

        foreach (var deloId in BuildDeloIdCandidates(sourceUri, courtCaseNumber))
        {
            foreach (var queryNumber in BuildCaseNumberSearchValues(courtCaseNumber))
            {
                var resultHtml = await PostCaseSearchAsync(sourceUri, deloId, queryNumber, ct, searchByJudicialUid: false);
                var cardUri = ExtractCaseCardUri(resultHtml, sourceUri, courtCaseNumber);
                if (cardUri is not null)
                {
                    return cardUri;
                }
            }
        }

        return null;
    }

    private static string BuildCaseCardEndpointCacheKey(Uri sourceUri, string courtCaseNumber)
    {
        var srvNum = FirstNotEmpty(ExtractQueryValue(sourceUri, "srv_num"), "1");
        var deloId = ExtractQueryValue(sourceUri, "delo_id");
        var normalizedCaseNumber = NormalizeText(courtCaseNumber);
        return $"{sourceUri.Scheme}://{sourceUri.IdnHost}:{sourceUri.Port}|{srvNum}|{deloId}|{normalizedCaseNumber}";
    }

    private async Task<string> GetJudicialUidSearchAsync(Uri sourceUri, string deloId, string judicialUid, CancellationToken ct)
    {
        var srvNum = FirstNotEmpty(ExtractQueryValue(sourceUri, "srv_num"), "1");
        var modulesUri = new Uri(sourceUri,
            $"/modules.php?name=sud_delo&srv_num={Uri.EscapeDataString(srvNum)}&name_op=r_juid&delo_id={Uri.EscapeDataString(deloId)}&case_type=0&judicial_uid={Uri.EscapeDataString(judicialUid.Trim())}");
        return await ReadHtmlAsync(modulesUri, ct);
    }

    private async Task<string> PostCaseSearchAsync(
        Uri sourceUri,
        string deloId,
        string searchValue,
        CancellationToken ct,
        bool searchByJudicialUid)
    {
        var srvNum = FirstNotEmpty(ExtractQueryValue(sourceUri, "srv_num"), "1");
        var modulesUri = new Uri(sourceUri, "/modules.php");
        var searchField = searchByJudicialUid ? "p2_case__JUDICIAL_UIDSS" : "p2_case__CASE_NUMBERSS";
        var formValues = new Dictionary<string, string>
        {
            ["name"] = "sud_delo",
            ["srv_num"] = srvNum,
            ["name_op"] = "r",
            ["delo_id"] = deloId,
            ["case_type"] = "0",
            ["new"] = "0",
            ["delo_table"] = "p2_case",
            [searchField] = searchValue,
            ["list"] = "ON",
        };

        return await ReadHtmlAsync(modulesUri, ct, formValues);
    }

    public static SudrfCourtCaseData ParseCaseHtml(string html, Uri sourceUri, DateTime? nowUtc = null)
    {
        var blocks = ExtractAllContentBlocks(html);
        var labelValues = ExtractCaseLabelValues(blocks);
        var movements = ExtractMovementEvents(blocks);
        var participants = ExtractParticipants(blocks);
        var caseOutcome = GetValue(labelValues, "результат рассмотрения");
        var decisionAt = ResolveDecisionAt(
            movements,
            ParseDate(GetValue(labelValues, "дата рассмотрения")),
            caseOutcome);
        var courtActs = ExtractCourtActs(movements, sourceUri, caseOutcome, decisionAt);
        var nextHearing = ResolveNextHearing(movements, nowUtc ?? DateTime.UtcNow);
        var caseNumber = ExtractCaseNumber(html);
        var courtName = FirstNotEmpty(ExtractCourtName(html), GetValue(labelValues, "суд"));
        var category = FirstNotEmpty(GetValue(labelValues, "категория дела"), GetValue(labelValues, "категория"));
        var judgeName = FirstNotEmpty(GetValue(labelValues, "судья"), GetValue(labelValues, "докладчик"));
        var lowerCourtCaseNumber = FirstNotEmpty(
            GetValue(labelValues, "номер дела в суде нижестоящей инстанции"),
            GetValue(labelValues, "номер дела нижестоящего суда"),
            GetValue(labelValues, "номер дела в первой инстанции"));
        var instance = ResolveInstance(sourceUri, caseNumber);
        var explicitUid = FirstNotEmpty(
            GetValue(labelValues, "уникальный идентификатор дела"),
            GetValue(labelValues, "уникальный идентификатор дела (уид)"),
            GetValue(labelValues, "уид"));
        var milestones = ExtractPreviewMilestones(blocks, movements);

        return new SudrfCourtCaseData
        {
            SourceUrl = sourceUri.ToString(),
            CourtName = courtName,
            CaseNumber = caseNumber,
            JudicialUid = FirstNotEmpty(NormalizeUid(explicitUid), explicitUid, GetValue(labelValues, "уин"), ExtractJudicialUid(html)),
            HasExplicitUid = NormalizeUid(explicitUid) is not null,
            Category = category,
            JudgeName = judgeName,
            SecretaryName = FirstNotEmpty(
                GetValue(labelValues, "секретарь"),
                GetValue(labelValues, "секретарь судебного заседания"),
                GetValue(labelValues, "помощник судьи")),
            LowerCourtName = FirstNotEmpty(
                GetValue(labelValues, "суд первой инстанции"),
                GetValue(labelValues, "суд (судебный участок) первой инстанции"),
                GetValue(labelValues, "нижестоящий суд")),
            LowerCourtCaseNumber = lowerCourtCaseNumber,
            Instance = instance,
            ReceivedAt = ParseDate(GetValue(labelValues, "дата поступления")),
            DecisionAt = decisionAt,
            CaseOutcome = caseOutcome,
            NextHearingAt = nextHearing?.ScheduledAt,
            NextHearingPlace = nextHearing?.Place ?? string.Empty,
            MovementEvents = movements,
            PreviewMilestones = milestones,
            HigherCourt = ExtractHigherCourtHint(blocks, movements, instance, sourceUri),
            Participants = participants,
            CourtActs = courtActs,
        };
    }

    private static bool HasCaseCardData(SudrfCourtCaseData data)
        => !string.IsNullOrWhiteSpace(data.CaseNumber) || data.MovementEvents.Count > 0;

    private static IReadOnlyList<string> BuildDeloIdCandidates(Uri sourceUri, string courtCaseNumber)
    {
        var values = new List<string>();
        AddIfPresent(ExtractQueryValue(sourceUri, "delo_id"));

        var normalized = courtCaseNumber.Trim().ToLowerInvariant();
        if (normalized.StartsWith("33", StringComparison.Ordinal)
            || IsJudicialUid(courtCaseNumber)
            || normalized.Contains("апелля", StringComparison.OrdinalIgnoreCase))
        {
            AddIfPresent("42");
        }

        AddIfPresent("1540005");
        AddIfPresent("1540001");
        AddIfPresent("41");
        return values;

        void AddIfPresent(string? value)
        {
            if (string.IsNullOrWhiteSpace(value) || values.Contains(value, StringComparer.Ordinal))
            {
                return;
            }

            values.Add(value);
        }
    }

    private static IReadOnlyList<string> BuildCaseNumberSearchValues(string courtCaseNumber)
    {
        var values = new List<string>();
        AddIfPresent(courtCaseNumber);
        var dashIndex = courtCaseNumber.IndexOf('-', StringComparison.Ordinal);
        if (dashIndex >= 0 && dashIndex + 1 < courtCaseNumber.Length)
        {
            AddIfPresent(courtCaseNumber[(dashIndex + 1)..]);
        }

        var normalized = courtCaseNumber.Replace('–', '-').Replace('—', '-');
        if (!string.Equals(normalized, courtCaseNumber, StringComparison.Ordinal))
        {
            AddIfPresent(normalized);
        }

        return values;

        void AddIfPresent(string? value)
        {
            var normalizedValue = NormalizeOptional(value);
            if (normalizedValue is null || values.Contains(normalizedValue, StringComparer.OrdinalIgnoreCase))
            {
                return;
            }

            values.Add(normalizedValue);
        }
    }

    private static bool UriEquals(Uri left, Uri right)
        => string.Equals(left.GetLeftPart(UriPartial.Path), right.GetLeftPart(UriPartial.Path), StringComparison.OrdinalIgnoreCase)
            && string.Equals(left.Query, right.Query, StringComparison.OrdinalIgnoreCase);

    private static bool IsJudicialUid(string value)
        => JudicialUidValueRegex().IsMatch(value.Trim());

    private static Uri? ExtractCaseCardUri(string html, Uri sourceUri, string? courtCaseNumber)
    {
        var expected = courtCaseNumber?.Trim();
        var byUid = !string.IsNullOrEmpty(expected) && IsJudicialUid(expected);
        var numbers = !string.IsNullOrEmpty(expected) && !byUid ? BuildCaseNumberSearchValues(expected) : [];
        Uri? fallback = null;
        foreach (Match row in RowRegex().Matches(html))
        {
            var rowHtml = row.Groups["row"].Value;
            foreach (Match link in CaseCardLinkRegex().Matches(rowHtml))
            {
                var href = WebUtility.HtmlDecode(link.Groups["href"].Value);
                if (!Uri.TryCreate(sourceUri, href, out var card)
                    || !string.Equals(card.IdnHost, sourceUri.IdnHost, StringComparison.OrdinalIgnoreCase)
                    || (card.Scheme != sourceUri.Scheme && card.Scheme != Uri.UriSchemeHttps)
                    || !card.IsDefaultPort || card.UserInfo.Length != 0
                    || !string.Equals(ExtractQueryValue(card, "name_op"), "case", StringComparison.OrdinalIgnoreCase)
                    || (string.IsNullOrWhiteSpace(ExtractQueryValue(card, "case_id"))
                        && string.IsNullOrWhiteSpace(ExtractQueryValue(card, "_id"))))
                {
                    continue;
                }

                if (string.IsNullOrEmpty(expected)) return card;
                var text = NormalizeText(rowHtml);
                if (byUid)
                {
                    // Different courts can share the numeric tail. Never follow the first unrelated case.
                    if (text.Contains(expected, StringComparison.OrdinalIgnoreCase)
                        || string.Equals(ExtractQueryValue(card, "judicial_uid"), expected, StringComparison.OrdinalIgnoreCase))
                    {
                        return card;
                    }
                    continue;
                }

                if (numbers.Any(number => text.Contains(number, StringComparison.OrdinalIgnoreCase))) return card;
                fallback ??= card;
            }
        }
        return fallback;
    }

    private static bool TryCreateSudrfUri(string? sourceUrl, out Uri uri)
    {
        uri = null!;
        if (!Uri.TryCreate(sourceUrl, UriKind.Absolute, out var parsed))
        {
            return false;
        }

        if (!string.Equals(parsed.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)
            && !string.Equals(parsed.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        if (!parsed.IdnHost.EndsWith(".sudrf.ru", StringComparison.OrdinalIgnoreCase)
            || !parsed.IsDefaultPort || parsed.UserInfo.Length != 0)
        {
            return false;
        }

        uri = parsed;
        return true;
    }

    private static Encoding ResolveEncoding(string? charset, byte[] bytes)
    {
        var normalized = charset?.Trim().Trim('"');
        if (!string.IsNullOrWhiteSpace(normalized))
        {
            try
            {
                return Encoding.GetEncoding(normalized);
            }
            catch (ArgumentException)
            {
            }
        }

        var head = Encoding.ASCII.GetString(bytes, 0, Math.Min(bytes.Length, 4096));
        var match = CharsetRegex().Match(head);
        if (match.Success)
        {
            try
            {
                return Encoding.GetEncoding(match.Groups["charset"].Value);
            }
            catch (ArgumentException)
            {
            }
        }

        return Encoding.UTF8;
    }

    private static Dictionary<string, string> ExtractCaseLabelValues(IReadOnlyList<string> blocks)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var blockHtml in blocks)
        {
            foreach (var row in ExtractRows(blockHtml))
            {
                // Card attributes are rendered as label/value pairs. Restricting the
                // row shape keeps movement and participant tables out of this map.
                if (row.Count != 2)
                {
                    continue;
                }

                var label = NormalizeLabel(row[0]);
                var value = NormalizeText(row[1]);
                if (!string.IsNullOrWhiteSpace(label) && !string.IsNullOrWhiteSpace(value))
                {
                    values.TryAdd(label, value);
                }
            }
        }

        return values;
    }

    private static IReadOnlyList<SudrfCourtMovementEvent> ExtractMovementEvents(IReadOnlyList<string> blocks)
    {
        var events = new List<SudrfCourtMovementEvent>();
        foreach (var blockHtml in ExtractSemanticContentBlocks(
                     blocks,
                     static text => (text.Contains("наименование события", StringComparison.OrdinalIgnoreCase)
                                     || text.Contains("событие", StringComparison.OrdinalIgnoreCase))
                         && text.Contains("дата", StringComparison.OrdinalIgnoreCase)))
        {
            var rows = ExtractRows(blockHtml);
            var headers = Array.Empty<string>();
            foreach (var row in rows)
            {
                if (row.Count < 2)
                {
                    continue;
                }

                if (IsHeaderRow(row))
                {
                    headers = row.Select(NormalizeLabel).ToArray();
                    continue;
                }

                var title = GetCell(headers, row, "наименование события", "событие");
                if (string.IsNullOrWhiteSpace(title))
                {
                    title = row[0];
                }

                var dateText = GetCell(headers, row, "дата события", "дата заседания");
                if (string.IsNullOrWhiteSpace(dateText))
                {
                    var dateColumn = Array.FindIndex(headers, static header =>
                        header.Contains("дата", StringComparison.OrdinalIgnoreCase)
                        && !header.Contains("размещен", StringComparison.OrdinalIgnoreCase)
                        && !header.Contains("публикаци", StringComparison.OrdinalIgnoreCase));
                    if (dateColumn >= 0 && dateColumn < row.Count)
                    {
                        dateText = row[dateColumn];
                    }
                    else if (headers.Length == 0)
                    {
                        dateText = row.FirstOrDefault(ContainsDate) ?? string.Empty;
                    }
                }
                var timeText = FirstNotEmpty(GetCell(headers, row, "время"), row.FirstOrDefault(ContainsTime));
                var scheduledAt = ParseDateTime(dateText, timeText);
                if (string.IsNullOrWhiteSpace(title) || scheduledAt is null && !ContainsDate(string.Join(' ', row)))
                {
                    continue;
                }

                var place = GetCell(headers, row, "место", "зал");
                var result = GetCell(headers, row, "результат");
                var reason = GetCell(headers, row, "основание", "причина");
                var posted = ParseDate(GetCell(headers, row, "дата размещения", "размещено"));
                var secretary = GetCell(headers, row, "секретар");

                events.Add(new SudrfCourtMovementEvent
                {
                    Title = title,
                    ScheduledAt = scheduledAt,
                    Place = place,
                    Result = result,
                    Reason = reason,
                    PostedAt = posted,
                    SourceSummary = BuildMovementSummary(title, scheduledAt, place, result, reason),
                    SecretaryName = secretary,
                });
            }
        }

        return events;
    }

    // Preview only. Issue by the court is not receipt by the client. Do not feed writs or
    // inferred transfers into hearing reconciliation, complaint ownership or task completion.
    private static IReadOnlyList<CourtSourceMilestone> ExtractPreviewMilestones(
        IReadOnlyList<string> blocks, IReadOnlyList<SudrfCourtMovementEvent> movements)
    {
        var days = new HashSet<CourtSourceMilestone>();
        foreach (var movement in movements)
        {
            if (movement.ScheduledAt is not { } date) continue;
            var title = NormalizeLabel(movement.Title) switch
            {
                "регистрация жалобы (представления) в суде" or "регистрация жалобы в суде"
                    => "Зарегистрирована жалоба или представление",
                "поступила апелляционная жалоба" => "Поступила апелляционная жалоба",
                "поступила кассационная жалоба" => "Поступила кассационная жалоба",
                "направлено в суд апелляционной инстанции" or "направлено в суд кассационной инстанции"
                    => "Направлено в вышестоящую инстанцию",
                "направлено в вышестоящую инстанцию" => "Направлено в вышестоящую инстанцию",
                "возвращено из вышестоящей инстанции" => "Возвращено из вышестоящей инстанции",
                _ => null,
            };
            if (title is not null) days.Add(new(DateOnly.FromDateTime(date), title));
        }

        foreach (var block in blocks)
        {
            if (!block.Contains("выдачи", StringComparison.OrdinalIgnoreCase)) continue;
            string[] headers = [];
            foreach (var row in ExtractRows(block))
            {
                if (row.Any(cell => cell.Contains("выдачи", StringComparison.OrdinalIgnoreCase)) || IsHeaderRow(row))
                {
                    var columns = row.Select(NormalizeLabel).ToArray();
                    headers = columns.Contains("дата выдачи") && columns.Contains("статус")
                        && (columns.Contains("серия, номер бланка") || columns.Contains("номер электронного ид"))
                        ? columns : [];
                    continue;
                }

                if (headers.Length == 0 || row.Count != headers.Length
                    || !string.Equals(row[Array.IndexOf(headers, "статус")], "Выдан", StringComparison.OrdinalIgnoreCase)
                    || ParseDate(row[Array.IndexOf(headers, "дата выдачи")]) is not { } issued) continue;
                days.Add(new(DateOnly.FromDateTime(issued), "Суд выдал исполнительный лист"));
            }
        }

        // Repeated sections and multiple documents on one day produce one marker per event type.
        return days.OrderByDescending(item => item.Date).ThenBy(item => item.Title, StringComparer.Ordinal).Take(20).ToList();
    }

    private static IReadOnlyList<SudrfCourtAct> ExtractCourtActs(
        IReadOnlyList<SudrfCourtMovementEvent> movements,
        Uri sourceUri,
        string caseOutcome,
        DateTime? decisionAt)
    {
        var acts = new List<SudrfCourtAct>();
        foreach (var movement in movements)
        {
            var actTitle = ResolveCourtActTitle(movement);
            if (string.IsNullOrWhiteSpace(actTitle))
            {
                continue;
            }

            var actDate = movement.ScheduledAt?.Date ?? movement.PostedAt?.Date;
            var result = FirstNotEmpty(movement.Result, movement.Reason);
            acts.Add(new SudrfCourtAct
            {
                Title = actTitle,
                ActDate = actDate,
                PostedAt = movement.PostedAt?.Date,
                Result = result,
                Summary = BuildCourtActSummary(actTitle, actDate, result, movement.SourceSummary),
                SourceUrl = sourceUri.ToString(),
            });
        }

        var decisionActs = acts
            .Where(static item => item.Title == "Решение суда")
            .OrderByDescending(static item => item.Summary.Contains("мотивирован", StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(static item => item.ActDate)
            .ToList();
        if (decisionActs.Count > 1)
        {
            var retainedDecision = decisionActs[0];
            acts.RemoveAll(static item => item.Title == "Решение суда");
            acts.Add(retainedDecision);
        }

        if (!string.IsNullOrWhiteSpace(caseOutcome) && decisionAt.HasValue)
        {
            var existingDecision = acts.FirstOrDefault(static item => item.Title == "Решение суда");
            if (existingDecision is not null)
            {
                acts.Remove(existingDecision);
            }

            acts.Add(new SudrfCourtAct
            {
                Title = "Решение суда",
                ActDate = decisionAt.Value.Date,
                PostedAt = existingDecision?.PostedAt,
                Result = caseOutcome,
                Summary = BuildCourtActSummary(
                    "Решение суда",
                    decisionAt.Value.Date,
                    caseOutcome,
                    existingDecision?.Summary ?? string.Empty),
                SourceUrl = sourceUri.ToString(),
            });
        }

        return acts
            .GroupBy(static item => BuildCourtActKey(item.Title, item.ActDate, item.Result), StringComparer.OrdinalIgnoreCase)
            .Select(static group => group.First())
            .ToList();
    }

    private static DateTime? ResolveDecisionAt(
        IReadOnlyList<SudrfCourtMovementEvent> movements,
        DateTime? considerationAt,
        string caseOutcome)
    {
        var motivatedDecision = movements
            .Where(static movement => movement.ScheduledAt.HasValue
                && CourtSyncNormalization.IsConfirmedDecisionMovement(movement.Title, movement.Result, movement.Reason)
                && $"{movement.Title} {movement.Result} {movement.Reason}".Contains("мотивированное решение", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(static movement => movement.ScheduledAt)
            .FirstOrDefault();
        if (motivatedDecision?.ScheduledAt is { } motivatedDecisionAt)
        {
            return motivatedDecisionAt.Date;
        }

        var finalDecision = movements
            .Where(static movement => movement.ScheduledAt.HasValue
                && CourtSyncNormalization.IsConfirmedDecisionMovement(movement.Title, movement.Result, movement.Reason))
            .OrderByDescending(static movement => movement.ScheduledAt)
            .FirstOrDefault();
        return finalDecision?.ScheduledAt?.Date
            ?? (CourtSyncNormalization.IsConfirmedDecisionMovement(null, caseOutcome, null)
                ? considerationAt?.Date
                : null);
    }

    private static string ResolveCourtActTitle(SudrfCourtMovementEvent movement)
    {
        if (!IsConfirmedCourtActMovement(movement))
        {
            return string.Empty;
        }

        var text = $"{movement.Title} {movement.Result} {movement.Reason}";
        if (text.Contains("апелляционное определение", StringComparison.OrdinalIgnoreCase))
        {
            return "Апелляционное определение";
        }

        if (text.Contains("кассационное определение", StringComparison.OrdinalIgnoreCase)
            || text.Contains("кассационное постановление", StringComparison.OrdinalIgnoreCase))
        {
            return "Кассационный судебный акт";
        }

        if (ContainsFinalDecisionText(text)
            && CourtSyncNormalization.IsConfirmedDecisionMovement(movement.Title, movement.Result, movement.Reason))
        {
            return "Решение суда";
        }

        if (text.Contains("определение", StringComparison.OrdinalIgnoreCase))
        {
            return "Определение суда";
        }

        if (text.Contains("постановление", StringComparison.OrdinalIgnoreCase))
        {
            return "Постановление суда";
        }

        return string.Empty;
    }

    private static bool IsConfirmedCourtActMovement(SudrfCourtMovementEvent movement)
    {
        if (CourtSyncNormalization.IsConfirmedDecisionMovement(movement.Title, movement.Result, movement.Reason))
        {
            return true;
        }

        var sourceResult = $"{movement.Result} {movement.Reason}";
        var status = CourtSyncNormalization.ResolveMovementStatusFromResult(sourceResult);
        if (status is CourtSyncNormalization.MovementStatuses.Postponed
            or CourtSyncNormalization.MovementStatuses.Cancelled
            || (status == CourtSyncNormalization.MovementStatuses.Scheduled
                && !string.IsNullOrWhiteSpace(sourceResult)))
        {
            return false;
        }

        var title = movement.Title;
        return title.Contains("вынесено апелляционное определение", StringComparison.OrdinalIgnoreCase)
            || title.Contains("вынесено кассационное определение", StringComparison.OrdinalIgnoreCase)
            || title.Contains("вынесено кассационное постановление", StringComparison.OrdinalIgnoreCase)
            || title.Contains("вынесено определение", StringComparison.OrdinalIgnoreCase)
            || title.Contains("вынесено постановление", StringComparison.OrdinalIgnoreCase)
            || sourceResult.Contains("оставлено без изменения", StringComparison.OrdinalIgnoreCase)
            || sourceResult.Contains("оставлена без удовлетворения", StringComparison.OrdinalIgnoreCase)
            || sourceResult.Contains("оставлено без удовлетворения", StringComparison.OrdinalIgnoreCase);
    }

    private static bool ContainsFinalDecisionText(string value)
    {
        var hasExplicitOutcome = value.Contains("вынесено решение", StringComparison.OrdinalIgnoreCase)
            || value.Contains("мотивированное решение", StringComparison.OrdinalIgnoreCase)
            || value.Contains("иск удовлетвор", StringComparison.OrdinalIgnoreCase)
            || value.Contains("заявление удовлетвор", StringComparison.OrdinalIgnoreCase)
            || value.Contains("жалоба удовлетвор", StringComparison.OrdinalIgnoreCase)
            || value.Contains("в удовлетворении отказ", StringComparison.OrdinalIgnoreCase)
            || value.Contains("производство прекращено", StringComparison.OrdinalIgnoreCase)
            || value.Contains("оставлено без рассмотрения", StringComparison.OrdinalIgnoreCase);
        if (hasExplicitOutcome)
        {
            return true;
        }

        var onlyReferencesDecisionForAppeal = value.Contains("обжал", StringComparison.OrdinalIgnoreCase)
            || value.Contains("апелляцион", StringComparison.OrdinalIgnoreCase)
            || value.Contains("кассацион", StringComparison.OrdinalIgnoreCase)
            || value.Contains("жалоба на решение", StringComparison.OrdinalIgnoreCase);
        return !onlyReferencesDecisionForAppeal
            && (value.Contains("решение суда", StringComparison.OrdinalIgnoreCase)
                || value.Contains("решение по делу", StringComparison.OrdinalIgnoreCase));
    }

    private static string BuildCourtActSummary(string title, DateTime? actDate, string result, string sourceSummary)
    {
        var parts = new List<string> { title };
        if (actDate.HasValue)
        {
            parts.Add(actDate.Value.ToString("dd.MM.yyyy", RussianCulture));
        }

        if (!string.IsNullOrWhiteSpace(result))
        {
            parts.Add(result);
        }

        if (!string.IsNullOrWhiteSpace(sourceSummary))
        {
            parts.Add(sourceSummary);
        }

        return string.Join("; ", parts);
    }

    private static string BuildCourtActKey(string title, DateTime? actDate, string result)
        => $"{NormalizeText(title)}|{actDate:yyyy-MM-dd}|{NormalizeText(result)}";

    private static IReadOnlyList<SudrfCourtParticipant> ExtractParticipants(IReadOnlyList<string> blocks)
    {
        var participants = new List<SudrfCourtParticipant>();
        foreach (var blockHtml in ExtractSemanticContentBlocks(
                     blocks,
                     static text => (text.Contains("вид лица", StringComparison.OrdinalIgnoreCase)
                             || text.Contains("лицо", StringComparison.OrdinalIgnoreCase))
                         && (text.Contains("фамилия / наименование", StringComparison.OrdinalIgnoreCase)
                             || text.Contains("фио / наименование", StringComparison.OrdinalIgnoreCase))))
        {
            foreach (var row in ExtractRows(blockHtml))
            {
                if (row.Count < 2 || IsHeaderRow(row) || IsParticipantHeaderRow(row))
                {
                    continue;
                }

                var role = row[0];
                var name = row[1];
                if (string.IsNullOrWhiteSpace(role) || string.IsNullOrWhiteSpace(name))
                {
                    continue;
                }

                participants.Add(new SudrfCourtParticipant
                {
                    Role = role,
                    Name = name,
                    Details = row.Count > 2 ? string.Join("; ", row.Skip(2).Where(static value => !string.IsNullOrWhiteSpace(value))) : string.Empty,
                });
            }
        }

        return participants;
    }

    private static IReadOnlyList<string> ExtractSemanticContentBlocks(
        IReadOnlyList<string> blocks,
        Func<string, bool> matchesSection)
        => blocks
            .Where(block => matchesSection(StripTags(block)))
            .Distinct(StringComparer.Ordinal)
            .ToList();

    private static IReadOnlyList<string> ExtractAllContentBlocks(string html)
    {
        var blockIds = Enumerable.Range(1, 16)
            .Select(static index => $"cont{index}")
            .Concat(ContentDivWithIdRegex()
            .Matches(html)
            .Select(static match => match.Groups["id"].Value)
            .Where(static id => !string.IsNullOrWhiteSpace(id)))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        return blockIds
            .SelectMany(id => ExtractContentBlocks(html, id))
            .Distinct(StringComparer.Ordinal)
            .ToList();
    }

    private static IReadOnlyList<string> ExtractContentBlocks(string html, string blockName)
    {
        var blocks = new List<string>();
        foreach (Match tableMatch in TableByClassRegex(blockName).Matches(html))
        {
            blocks.Add(tableMatch.Groups["body"].Value);
        }

        var idMatch = ContentDivByIdRegex(blockName).Match(html);
        if (!idMatch.Success)
        {
            return blocks;
        }

        var start = idMatch.Index + idMatch.Length;
        var end = html.Length;
        foreach (Match next in NextContentDivRegex().Matches(html, start))
        {
            if (next.Index > start)
            {
                end = next.Index;
                break;
            }
        }

        if (string.Equals(blockName, "cont4", StringComparison.OrdinalIgnoreCase))
        {
            var printBlockIndex = html.IndexOf("<div align=", start, StringComparison.OrdinalIgnoreCase);
            if (printBlockIndex > start && printBlockIndex < end)
            {
                end = printBlockIndex;
            }
        }

        if (end > start)
        {
            blocks.Add(html[start..end]);
        }

        return blocks;
    }

    private static IReadOnlyList<IReadOnlyList<string>> ExtractRows(string tableHtml)
        => RowRegex()
            .Matches(tableHtml)
            .Select(static rowMatch => CellRegex()
                .Matches(rowMatch.Groups["row"].Value)
                .Select(static cellMatch => NormalizeText(cellMatch.Groups["cell"].Value))
                .ToList())
            .Where(static row => row.Any(static value => !string.IsNullOrWhiteSpace(value)))
            .ToList();

    private static string GetCell(IReadOnlyList<string> headers, IReadOnlyList<string> row, params string[] headerParts)
    {
        for (var i = 0; i < headers.Count && i < row.Count; i++)
        {
            if (headerParts.Any(part => headers[i].Contains(part, StringComparison.OrdinalIgnoreCase)))
            {
                return row[i];
            }
        }

        return string.Empty;
    }

    private static bool IsHeaderRow(IReadOnlyList<string> row)
    {
        var normalized = row.Select(NormalizeLabel).ToArray();
        return normalized.Any(static value => value.Contains("дата", StringComparison.OrdinalIgnoreCase))
            && normalized.Any(static value =>
                value.Contains("событие", StringComparison.OrdinalIgnoreCase)
                || value.Contains("наименование", StringComparison.OrdinalIgnoreCase)
                || value.Contains("участник", StringComparison.OrdinalIgnoreCase)
                || value.Contains("лицо", StringComparison.OrdinalIgnoreCase));
    }

    private static bool IsParticipantHeaderRow(IReadOnlyList<string> row)
    {
        if (row.Count < 2)
        {
            return false;
        }

        var first = NormalizeLabel(row[0]);
        var second = NormalizeLabel(row[1]);
        return (first.Contains("лицо", StringComparison.OrdinalIgnoreCase)
                || first.Contains("лица", StringComparison.OrdinalIgnoreCase)
                || first.Contains("участник", StringComparison.OrdinalIgnoreCase)
                || first.Contains("тип", StringComparison.OrdinalIgnoreCase))
            && (second.Contains("фио", StringComparison.OrdinalIgnoreCase)
                || second.Contains("наименование", StringComparison.OrdinalIgnoreCase)
                || second.Contains("имя", StringComparison.OrdinalIgnoreCase));
    }

    private static SudrfCourtMovementEvent? ResolveNextHearing(IReadOnlyList<SudrfCourtMovementEvent> movements, DateTime nowUtc)
    {
        var hearings = movements
            .Where(static item => item.ScheduledAt.HasValue && item.Title.Contains("судебное заседание", StringComparison.OrdinalIgnoreCase))
            .OrderBy(static item => item.ScheduledAt)
            .ToList();
        if (hearings.Count == 0)
        {
            return null;
        }

        var todayUtc = CalendarTimeZoneHelper.NormalizeUtcInstant(nowUtc).Date;
        return hearings.FirstOrDefault(item => item.ScheduledAt!.Value >= todayUtc);
    }

    private static DateTime? ParseDate(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var match = DateRegex().Match(value);
        return match.Success && DateTime.TryParseExact(match.Value, "dd.MM.yyyy", RussianCulture, DateTimeStyles.None, out var parsed)
            ? parsed
            : null;
    }

    private static DateTime? ParseDateTime(string? dateText, string? timeText)
    {
        var date = ParseDate(dateText);
        if (date is null)
        {
            return null;
        }

        var timeMatch = TimeRegex().Match($"{dateText} {timeText}");
        if (timeMatch.Success && TimeSpan.TryParseExact(timeMatch.Value, "hh\\:mm", RussianCulture, out var time))
        {
            return date.Value.Date.Add(time);
        }

        return date.Value.Date;
    }

    private static string ExtractCourtName(string html)
    {
        var titleMatch = TitleRegex().Match(html);
        if (!titleMatch.Success)
        {
            return string.Empty;
        }

        var title = NormalizeText(titleMatch.Groups["title"].Value);
        var dashIndex = title.IndexOf(" - ", StringComparison.Ordinal);
        return dashIndex > 0 ? title[..dashIndex].Trim() : title;
    }

    private static string ExtractCaseNumber(string html)
    {
        // Later sections can repeat the exact same field label for a previous
        // proceeding. Only cont1 belongs to the current case.
        foreach (var block in ExtractContentBlocks(html, "cont1"))
        {
            var next = CaseContentStartRegex().Match(block);
            var primary = next.Success ? block[..next.Index] : block;
            var number = GetValue(ExtractCaseLabelValues([primary]), "номер дела");
            if (!string.IsNullOrWhiteSpace(number)) return number;
        }

        // Only the card heading can substitute for a missing number field. Movement
        // history and lower court references may contain other valid case numbers.
        var content = CaseContentStartRegex().Match(html);
        var header = content.Success ? html[..content.Index] : html;
        foreach (Match heading in CaseHeadingRegex().Matches(header))
        {
            var match = CaseNumberRegex().Match(NormalizeText(heading.Groups["heading"].Value));
            if (match.Success) return NormalizeText(match.Groups["number"].Value);
        }
        return string.Empty;
    }

    private static string ExtractJudicialUid(string html)
    {
        var match = JudicialUidRegex().Match(WebUtility.HtmlDecode(html));
        return match.Success ? match.Groups["uid"].Value.Trim() : string.Empty;
    }

    private static string ExtractQueryValue(Uri uri, string name)
    {
        var query = uri.Query.TrimStart('?');
        foreach (var part in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var index = part.IndexOf('=', StringComparison.Ordinal);
            var key = index >= 0 ? part[..index] : part;
            if (!string.Equals(Uri.UnescapeDataString(key), name, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            return index >= 0 ? Uri.UnescapeDataString(part[(index + 1)..]) : string.Empty;
        }

        return string.Empty;
    }

    private static string ResolveInstance(Uri sourceUri, string caseNumber)
    {
        if (CassationCaseNumberRegex().IsMatch(caseNumber))
        {
            return "cassation";
        }

        if (AppealCaseNumberRegex().IsMatch(caseNumber))
        {
            return "appeal";
        }

        if (FirstCivilCaseNumberRegex().IsMatch(caseNumber))
        {
            return "first";
        }

        var deloId = ExtractQueryValue(sourceUri, "delo_id");
        if (string.Equals(deloId, "42", StringComparison.Ordinal))
        {
            return "appeal";
        }

        // A complaint in the movement history does not identify the current court.
        return "unknown";
    }

    private static string BuildMovementSummary(string title, DateTime? scheduledAt, string place, string result, string reason)
    {
        var parts = new List<string> { title };
        if (scheduledAt.HasValue)
        {
            parts.Add(scheduledAt.Value.ToString("dd.MM.yyyy HH:mm", RussianCulture));
        }

        if (!string.IsNullOrWhiteSpace(place))
        {
            parts.Add($"место: {place}");
        }

        if (!string.IsNullOrWhiteSpace(result))
        {
            parts.Add($"результат: {result}");
        }

        if (!string.IsNullOrWhiteSpace(reason))
        {
            parts.Add($"основание: {reason}");
        }

        return string.Join("; ", parts);
    }

    private static string GetValue(IReadOnlyDictionary<string, string> values, string key)
        => values.TryGetValue(NormalizeLabel(key), out var value) ? value : string.Empty;

    private static string? NormalizeOptional(string? value)
    {
        var normalized = value?.Trim();
        return string.IsNullOrWhiteSpace(normalized) ? null : normalized;
    }

    private static string FirstNotEmpty(params string?[] values)
        => values.FirstOrDefault(static value => !string.IsNullOrWhiteSpace(value))?.Trim() ?? string.Empty;

    private static bool ContainsDate(string? value)
        => !string.IsNullOrWhiteSpace(value) && DateRegex().IsMatch(value);

    private static bool ContainsTime(string? value)
        => !string.IsNullOrWhiteSpace(value) && TimeRegex().IsMatch(value);

    private static string NormalizeLabel(string value)
        => NormalizeText(value).TrimEnd(':').ToLowerInvariant();

    private static string NormalizeText(string value)
    {
        var text = Regex.Replace(value, @"<br\s*/?>", " ", RegexOptions.IgnoreCase);
        text = StripTags(text);
        return WhitespaceRegex().Replace(text.Replace('\u00a0', ' '), " ").Trim();
    }

    private static string StripTags(string value)
    {
        var withoutScripts = Regex.Replace(value, @"<script\b[^>]*>.*?</script>", " ", RegexOptions.IgnoreCase | RegexOptions.Singleline);
        withoutScripts = Regex.Replace(withoutScripts, @"<style\b[^>]*>.*?</style>", " ", RegexOptions.IgnoreCase | RegexOptions.Singleline);
        return WebUtility.HtmlDecode(TagsRegex().Replace(withoutScripts, " "));
    }

    private static Regex TableByClassRegex(string className)
        => new($@"<table\b[^>]*class\s*=\s*[""'][^""']*\b{Regex.Escape(className)}\b[^""']*[""'][^>]*>(?<body>.*?)</table>",
            RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant);

    private static Regex ContentDivByIdRegex(string id)
        => new($@"<div\b[^>]*id\s*=\s*[""']{Regex.Escape(id)}[""'][^>]*>",
            RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant);

    [GeneratedRegex(@"<div\b[^>]*id\s*=\s*[""']cont\d+[""'][^>]*>", RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant)]
    private static partial Regex NextContentDivRegex();

    [GeneratedRegex(@"<div\b[^>]*id\s*=\s*[""'](?<id>cont\d+)[""'][^>]*>", RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant)]
    private static partial Regex ContentDivWithIdRegex();

    [GeneratedRegex(@"charset\s*=\s*[""']?(?<charset>[a-z0-9_\-]+)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CharsetRegex();

    [GeneratedRegex(@"<tr\b[^>]*>(?<row>.*?)</tr>", RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant)]
    private static partial Regex RowRegex();

    [GeneratedRegex(@"<a\b[^>]*?\shref\s*=\s*[""'](?<href>[^""']*name_op=case[^""']*)[""']", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CaseCardLinkRegex();

    [GeneratedRegex(@"<t[dh]\b[^>]*>(?<cell>.*?)</t[dh]>", RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant)]
    private static partial Regex CellRegex();

    [GeneratedRegex(@"<title\b[^>]*>(?<title>.*?)</title>", RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant)]
    private static partial Regex TitleRegex();

    [GeneratedRegex("""<(?:div|table)\b[^>]*\s(?:class|id)\s*=\s*(?:["'][^"']*\bcont\d+\b|cont\d+\b)""", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CaseContentStartRegex();

    [GeneratedRegex("""<(?:h1\b[^>]*|div\b[^>]*\sclass\s*=\s*["']?casenumber(?=["'\s>])[^>]*)>(?<heading>[^<]{1,512})</(?:h1|div)\s*>""", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CaseHeadingRegex();

    [GeneratedRegex(@"^ДЕЛО\s*№\s*(?<number>[^\r\n<]+)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CaseNumberRegex();

    [GeneratedRegex(@"judicial_uid=(?<uid>[0-9A-ZА-Яa-zа-я\-_]+)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex JudicialUidRegex();

    [GeneratedRegex(@"^\d{2}[A-ZА-Я]{2}\d{4}-\d{2}-\d{4}-\d{6}-\d{2}$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex JudicialUidValueRegex();

    [GeneratedRegex(@"^33[аa]?\s*[-–—]\s*\d", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex AppealCaseNumberRegex();

    [GeneratedRegex(@"^2[аa]?\s*[-–—]\s*\d", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex FirstCivilCaseNumberRegex();

    [GeneratedRegex(@"\d{2}\.\d{2}\.\d{4}", RegexOptions.CultureInvariant)]
    private static partial Regex DateRegex();

    [GeneratedRegex(@"\d{2}:\d{2}", RegexOptions.CultureInvariant)]
    private static partial Regex TimeRegex();

    [GeneratedRegex(@"<[^>]+>", RegexOptions.CultureInvariant)]
    private static partial Regex TagsRegex();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant)]
    private static partial Regex WhitespaceRegex();

    [GeneratedRegex(@"(?:name|id|class|src)\s*=\s*[""'][^""']*(?:captcha|recaptcha|hcaptcha)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CaptchaFieldRegex();
}
