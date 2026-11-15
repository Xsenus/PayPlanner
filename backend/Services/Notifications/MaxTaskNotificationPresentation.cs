using System.Globalization;
using System.Text;
using System.Text.Json;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Notifications;

internal static class MaxTaskNotificationPresentation
{
    internal const string DueAtStampFormat = "yyyyMMddHHmmssffffff";

    internal static Uri? FrontendUri(IConfiguration? configuration)
    {
        var value = (configuration?["App:FrontendUrl"] ?? configuration?["Frontend:BaseUrl"]
            ?? configuration?["Frontend:PublicUrl"])?.Trim();
        return Uri.TryCreate(value, UriKind.Absolute, out var uri)
            && uri.Scheme == Uri.UriSchemeHttps && string.IsNullOrEmpty(uri.UserInfo)
            && string.IsNullOrEmpty(uri.Query) && string.IsNullOrEmpty(uri.Fragment) ? uri : null;
    }

    internal static Uri TaskUri(Uri frontend, int taskId) => new(frontend, $"/tasks/{taskId.ToString(CultureInfo.InvariantCulture)}");

    internal static int? TaskIdFromEventKey(string key)
    {
        if (!key.StartsWith("task:", StringComparison.Ordinal)) return null;
        var id = key.AsSpan(5);
        var separator = id.IndexOf(':');
        return separator > 0 && int.TryParse(id[..separator], NumberStyles.None, CultureInfo.InvariantCulture, out var value)
            && value > 0 ? value : null;
    }

    internal static bool TryTaskId(Uri? uri, Uri? frontend, out int taskId)
    {
        taskId = 0;
        return uri is { IsAbsoluteUri: true } && frontend is not null
            && uri.Scheme == frontend.Scheme && uri.IdnHost == frontend.IdnHost && uri.Port == frontend.Port
            && string.IsNullOrEmpty(uri.UserInfo) && string.IsNullOrEmpty(uri.Query) && string.IsNullOrEmpty(uri.Fragment)
            && uri.AbsolutePath.StartsWith("/tasks/", StringComparison.Ordinal)
            && int.TryParse(uri.AbsolutePath[7..], NumberStyles.None, CultureInfo.InvariantCulture, out taskId)
            && taskId > 0 && uri.AbsoluteUri == TaskUri(frontend, taskId).AbsoluteUri;
    }

    internal static string DueAtPrefix(int taskId) => FormattableString.Invariant($"task:{taskId}:due-at:");

    internal static bool TryReadCommentId(string key, int taskId, out int commentId)
    {
        commentId = 0;
        var prefix = FormattableString.Invariant($"task:{taskId}:comment:");
        return key.StartsWith(prefix, StringComparison.Ordinal)
            && int.TryParse(key.AsSpan(prefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out commentId)
            && commentId > 0;
    }

    internal static bool TryReadDueAtChange(string key, string prefix, out DateTime dueAt, out long precision, out long version)
    {
        const string legacyFormat = "yyyyMMddHHmm";
        dueAt = default;
        precision = version = 0;
        if (!key.StartsWith(prefix, StringComparison.Ordinal)) return false;

        var stampAndActor = key.AsSpan(prefix.Length);
        var separator = stampAndActor.IndexOf(':');
        var legacy = separator == legacyFormat.Length;
        var format = legacy ? legacyFormat : DueAtStampFormat;
        if (separator != format.Length || !DateTime.TryParseExact(stampAndActor[..separator], format,
            CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out dueAt))
            return false;

        var actorAndVersion = stampAndActor[(separator + 1)..];
        separator = actorAndVersion.IndexOf(':');
        if (separator <= 0 || !int.TryParse(actorAndVersion[..separator], NumberStyles.None, CultureInfo.InvariantCulture, out _)
            || !long.TryParse(actorAndVersion[(separator + 1)..], NumberStyles.None, CultureInfo.InvariantCulture, out version)
            || version > DateTime.MaxValue.Ticks)
            return false;

        // Match PostgreSQL's timestamp precision on both database providers.
        precision = legacy ? TimeSpan.TicksPerMinute : TimeSpan.TicksPerMicrosecond;
        return true;
    }

    internal static string ReassignedFromPrefix(int taskId) => FormattableString.Invariant($"task:{taskId}:reassigned-from:");

    internal static string ReassignedToPrefix(int taskId) => FormattableString.Invariant($"task:{taskId}:reassigned-to:");

    internal static string ReassignedObserverPrefix(int taskId) => FormattableString.Invariant($"task:{taskId}:reassigned-observer:");

    internal static string? ReadSpecificEventLabel(string notificationType, int taskId, string eventKey)
        => notificationType switch
        {
            UserNotificationTypes.TaskAssigned when eventKey.StartsWith(ReassignedToPrefix(taskId), StringComparison.Ordinal)
                => "Задача назначена вам",
            UserNotificationTypes.TaskChanged when eventKey.StartsWith(ReassignedFromPrefix(taskId), StringComparison.Ordinal)
                => "Задача снята с вас",
            UserNotificationTypes.TaskChanged when eventKey.StartsWith(ReassignedObserverPrefix(taskId), StringComparison.Ordinal)
                => "Изменён исполнитель задачи",
            UserNotificationTypes.TaskChanged when eventKey.StartsWith(DueAtPrefix(taskId), StringComparison.Ordinal)
                => "Изменён срок задачи",
            _ => null,
        };

    internal static string Render(string title, string notificationType, Uri uri, int taskId, string eventKey, string? changeMetadata = null,
        string? reminder = null)
    {
        var clean = new StringBuilder();
        var pendingSpace = false;
        foreach (var rune in title.EnumerateRunes())
        {
            var category = Rune.GetUnicodeCategory(rune);
            if (Rune.IsWhiteSpace(rune) || category == UnicodeCategory.Control)
            {
                pendingSpace = clean.Length > 0;
                continue;
            }
            // Убираем управляющие направлением письма знаки, сохраняя ZWJ в emoji.
            if (category == UnicodeCategory.Format && rune.Value != 0x200D) continue;
            if (pendingSpace) clean.Append(' ');
            pendingSpace = false;
            clean.Append(rune.ToString());
        }
        var normalized = clean.ToString();
        var boundaries = StringInfo.ParseCombiningCharacters(normalized);
        if (boundaries.Length > 160) normalized = normalized[..boundaries[160]] + "…";
        if (normalized.Length == 0) normalized = "Без названия";
        var specificEventLabel = ReadSpecificEventLabel(notificationType, taskId, eventKey);
        var change = specificEventLabel ?? UserNotificationTypes.Find(notificationType)!.Label;
        if (notificationType == UserNotificationTypes.TaskReminder)
        {
            change = reminder switch
            {
                "before7d" => "Напоминание за 7 дней",
                "before3d" => "Напоминание за 3 дня",
                "before1d" => "Напоминание за день",
                "before1h" => "Напоминание за час",
                "before15m" => "Напоминание за 15 минут",
                "atDue" => "Напоминание в срок",
                "dailyOverdue" => "Ежедневное напоминание о просрочке",
                _ => change,
            };
        }
        else if (notificationType == UserNotificationTypes.TaskChanged && specificEventLabel is null && changeMetadata is not null)
        {
            var fields = ReadPublicChangeFields(changeMetadata);
            if (fields.Count > 0) change = $"Изменения: {string.Join(", ", fields)}";
        }
        return $"Задача: {normalized}\n{change}\n{uri.AbsoluteUri}";
    }

    private static IReadOnlyList<string> ReadPublicChangeFields(string metadata)
    {
        var fields = new List<string>(3);
        try
        {
            using var document = JsonDocument.Parse(metadata);
            if (document.RootElement.ValueKind != JsonValueKind.Object
                || !document.RootElement.TryGetProperty("changeLabels", out var labels)
                || labels.ValueKind != JsonValueKind.Array)
                return fields;

            foreach (var item in labels.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.String) continue;
                var label = item.GetString()!;
                var separator = label.IndexOf(':');
                if (separator <= 0) continue;
                // Only fixed field names leave CRM. Values and free text stay in the task.
                var field = label[..separator].Trim() switch
                {
                    "Срок" => "срок",
                    "Срок согласования" => "срок согласования",
                    "Исполнитель" => "исполнитель",
                    "Постановщик" => "постановщик",
                    "Статус" => "статус",
                    "Приоритет" => "приоритет",
                    _ => null,
                };
                if (field is null || fields.Contains(field)) continue;
                fields.Add(field);
                if (fields.Count == 3) break;
            }
        }
        catch (JsonException)
        {
            // Older or malformed entries keep the generic event label.
        }
        return fields;
    }
}
