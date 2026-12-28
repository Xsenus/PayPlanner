using System.Text.RegularExpressions;

namespace PayPlanner.Api.Services;

internal static partial class InternalChatText
{
    public static HashSet<int> MentionIds(string text, IEnumerable<int>? explicitIds)
    {
        var ids = (explicitIds ?? []).Where(id => id > 0).ToHashSet();
        if (MayContainLinkIds(text))
            text = InlineTokenPattern().Replace(text, match => match.Groups[1].Success ? " " : match.Value);
        AddIds(text, ids);
        return ids;
    }

    // URL constituents are not mentions. The case feed separately checks which
    // of these IDs belong to readable participants before rendering a whole URL.
    public static HashSet<int> LinkIds(string text)
    {
        var ids = new HashSet<int>();
        if (MayContainLinkIds(text))
            foreach (Match token in InlineTokenPattern().Matches(text))
                if (token.Groups[1].Success) AddIds(token.Value, ids);
        return ids;
    }

    private static bool MayContainLinkIds(string text)
        => text.Contains("@[", StringComparison.Ordinal) && text.Contains("http", StringComparison.Ordinal);

    private static void AddIds(string text, HashSet<int> ids)
    {
        foreach (Match match in MentionPattern().Matches(text))
            if (int.TryParse(match.Groups[1].Value, out var id) && id > 0) ids.Add(id);
    }

    // Mirror ChatMessageText: strip the list marker before matching inline
    // code, emphasis and bare links. A leading bullet must not open emphasis.
    [GeneratedRegex(@"^ {0,3}[-*] +|(https?://[^\s\uFEFF]+)|\*\*[^*\r\n]+\*\*|`[^`\r\n]+`|\*[^*\r\n]+\*", RegexOptions.CultureInvariant | RegexOptions.Multiline)]
    private static partial Regex InlineTokenPattern();

    [GeneratedRegex(@"@\[(\d+)\]", RegexOptions.CultureInvariant)]
    private static partial Regex MentionPattern();
}
