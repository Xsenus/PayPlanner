using System.Net;
using System.Text.RegularExpressions;
using PayPlanner.Api.Services.LegalIntegrations.Models;

namespace PayPlanner.Api.Services.LegalIntegrations;

public sealed partial class SudrfCourtSyncService
{
    [GeneratedRegex(@"^88[аa]?\s*[-–—]\s*\d", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CassationCaseNumberRegex();

    [GeneratedRegex(@"<a\b[^>]*?\shref\s*=\s*[""'](?<href>[^""']{1,1000})[""']", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex CourtLinkRegex();

    public static string? NormalizeUid(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var uid = Regex.Replace(WhitespaceRegex().Replace(value, ""), "[‐‑‒–—−]", "-").ToUpperInvariant();
        return IsJudicialUid(uid) ? uid : null;
    }

    private static bool MatchesNumber(string? instance, string number) => instance switch
    {
        "appeal" => AppealCaseNumberRegex().IsMatch(number),
        "cassation" => CassationCaseNumberRegex().IsMatch(number),
        "first" => FirstCivilCaseNumberRegex().IsMatch(number),
        _ => false,
    };

    public static bool IsRelatedCaseUrl(string? url)
        => url is { Length: <= 1000 } && TryCreateSudrfUri(url, out var uri)
            && uri.Scheme == Uri.UriSchemeHttps && uri.Fragment.Length == 0
            && uri.AbsolutePath == "/modules.php" && ExtractQueryValue(uri, "name") == "sud_delo"
            && ExtractQueryValue(uri, "name_op") == "case"
            && (ExtractQueryValue(uri, "case_id").Length != 0 ^ ExtractQueryValue(uri, "_id").Length != 0)
            && uri.Query.TrimStart('?').Split('&').Select(part => Uri.UnescapeDataString(part.Split('=')[0]))
                .GroupBy(key => key, StringComparer.OrdinalIgnoreCase).All(group => group.Count() == 1);

    public static bool CanSyncRelated(string? primaryUrl, string? primaryUid, string? instance, string? url, string? uid, string? number)
        => instance is "appeal" or "cassation" && number is { Length: > 0 and <= 100 }
            && MatchesNumber(instance, number) && IsRelatedCaseUrl(url)
            && !string.Equals(primaryUrl?.Trim(), url, StringComparison.OrdinalIgnoreCase)
            && NormalizeUid(primaryUid) is { } expected && expected == NormalizeUid(uid);

    internal static bool ConfirmsRelatedCard(SudrfCourtCaseData data, string target, string uid)
        => data.HasExplicitUid && NormalizeUid(data.JudicialUid) == uid && data.Instance == target
            && MatchesNumber(target, data.CaseNumber) && data.CaseNumber.Length <= 100
            && !string.IsNullOrWhiteSpace(data.CourtName) && data.CourtName.Length <= 200
            && IsRelatedCaseUrl(data.SourceUrl);

    // Court websites use different contN numbers for "Обжалование". Read only
    // explicit complaint/transfer rows. A tab name, a lower-court reference or a
    // deadline for filing a complaint does not establish an outgoing transfer.
    private static HigherCourtHint? ExtractHigherCourtHint(
        IReadOnlyList<string> blocks, IReadOnlyList<SudrfCourtMovementEvent> movements, string instance, Uri source)
    {
        if (instance is not ("first" or "appeal")) return null;
        var next = instance == "first" ? "appeal" : "cassation";
        var links = new HashSet<string>(StringComparer.Ordinal);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var transfers = movements.Where(movement => movement.ScheduledAt.HasValue)
            .Select(movement => NormalizeLabel(movement.Title)).Where(IsTransfer).ToHashSet(StringComparer.Ordinal);
        var signal = transfers.Count > 0;

        foreach (var block in blocks)
        {
            if (!block.Contains("жалоб", StringComparison.OrdinalIgnoreCase)
                && !block.Contains("инстанци", StringComparison.OrdinalIgnoreCase)
                && !block.Contains("вышестоящ", StringComparison.OrdinalIgnoreCase)) continue;
            string[] headers = [];
            foreach (Match match in RowRegex().Matches(block))
            {
                var row = match.Groups["row"].Value;
                var cells = CellRegex().Matches(row).Select(cell => cell.Groups["cell"].Value).ToArray();
                if (cells.Length < 2) continue;
                var text = cells.Select(NormalizeText).ToArray();
                var labels = text.Select(NormalizeLabel).ToArray();
                if (labels.Any(label => label.StartsWith("дата ", StringComparison.Ordinal)))
                {
                    headers = labels;
                    continue;
                }
                var receiver = labels.Length == 2 && IsReceiver(labels[0]) ? 1
                    : headers.Length == labels.Length ? Array.FindIndex(headers, IsReceiver) : -1;
                if (receiver >= 0)
                {
                    if (text[receiver].Length is > 0 and <= 200) names.Add(text[receiver]);
                    CollectLinks(cells[receiver]);
                }
                var complaintDate = Array.FindIndex(headers, label => label is "дата поступления" or "дата подачи"
                    or "дата поступления жалобы" or "дата регистрации жалобы" or "дата регистрации");
                var hasComplaint = headers.Length == labels.Length && complaintDate >= 0
                    && ParseDate(text[complaintDate]).HasValue && labels.Any(IsComplaint);
                if (hasComplaint || labels.Any(transfers.Contains))
                {
                    signal = true;
                    CollectLinks(row);
                }
                else if (labels[0] is "дело в вышестоящей инстанции" or "номер дела в вышестоящей инстанции"
                    || labels[0] == (next == "appeal" ? "дело в суде апелляционной инстанции" : "дело в суде кассационной инстанции"))
                {
                    CollectLinks(row);
                    signal |= MatchesNumber(next, text[1]);
                }
            }
        }
        return signal ? new(next, links.Take(3).ToArray(), names.Take(2).ToArray()) : null;

        bool IsComplaint(string label) => next == "appeal"
            ? label is "апелляционная жалоба" or "апелляционное представление" or "частная жалоба"
            : label is "кассационная жалоба" or "кассационное представление";
        bool IsReceiver(string label) => label is "вышестоящий суд" or "суд вышестоящей инстанции" or "суд, в который направлено дело"
            || label == (next == "appeal" ? "суд апелляционной инстанции" : "суд кассационной инстанции");
        bool IsTransfer(string label) => label == "направлено в вышестоящую инстанцию"
            || (next == "appeal"
                ? label is "поступила апелляционная жалоба" or "направлено в суд апелляционной инстанции"
                    or "регистрация жалобы (представления) в суде" or "регистрация жалобы в суде"
                    or "направлена апелляционная жалоба на решение суда"
                : label is "поступила кассационная жалоба" or "направлено в суд кассационной инстанции");

        void CollectLinks(string html)
        {
            foreach (Match link in CourtLinkRegex().Matches(html))
            {
                var href = WebUtility.HtmlDecode(link.Groups["href"].Value);
                if (!Uri.TryCreate(source, href, out var uri) || UriEquals(source, uri)
                    || !TryCreateSudrfUri(uri.AbsoluteUri, out _) || uri.Scheme != Uri.UriSchemeHttps) continue;
                if (IsRelatedCaseUrl(uri.AbsoluteUri)) links.Add(uri.AbsoluteUri);
                else if (uri.AbsolutePath == "/" && string.IsNullOrEmpty(uri.Query)
                    || uri.AbsolutePath == "/modules.php" && ExtractQueryValue(uri, "name") == "sud_delo"
                        && ExtractQueryValue(uri, "name_op") is "" or "sf" or "r_juid")
                    links.Add(uri.AbsoluteUri);
            }
        }
    }

    // A single related site is queried by full UID. Never use a numeric tail,
    // a general number search, or a URL supplied by an unrelated search row.
    internal async Task<IReadOnlyList<SudrfCourtCaseData>> FindHigherCourtAsync(
        string url, string uid, string instance, CancellationToken ct)
    {
        if (!TryCreateSudrfUri(url, out var site) || site.Scheme != Uri.UriSchemeHttps
            || NormalizeUid(uid) != uid || instance is not ("appeal" or "cassation")) return [];
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(25));
        try
        {
            var cards = new HashSet<Uri>();
            if (IsRelatedCaseUrl(url)) cards.Add(site);
            else
            {
                foreach (var deloId in BuildDeloIdCandidates(site, uid).Take(4))
                {
                    var html = await GetJudicialUidSearchAsync(site, deloId, uid, timeout.Token);
                    foreach (Match row in RowRegex().Matches(html))
                    {
                        var card = ExtractCaseCardUri(row.Value, site, uid);
                        if (card is null || !IsRelatedCaseUrl(card.AbsoluteUri)) continue;
                        cards.Add(card);
                        if (cards.Count == 3) break;
                    }
                    if (cards.Count > 0) break;
                }
            }
            var confirmed = new List<SudrfCourtCaseData>();
            foreach (var card in cards)
            {
                var data = ParseCaseHtml(await ReadHtmlAsync(card, timeout.Token), card);
                if (ConfirmsRelatedCard(data, instance, uid)) confirmed.Add(data);
            }
            return confirmed;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex) when (ex is OperationCanceledException or TimeoutException or CourtSyncCircuitOpenException
            or HttpRequestException or SudrfCourtSyncException)
        {
            LogSafeRequestFailure("related", site, ex);
            throw new SudrfCourtSyncException("Не удалось проверить принимающий суд. Повторите поиск позже.", ex);
        }
    }
}
