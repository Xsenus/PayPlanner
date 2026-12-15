using System.Text.RegularExpressions;

namespace PayPlanner.Api.Services.Postal;

internal static class PostalStatuses
{
    // Only an explicit switch to tracking opts a journal entry into requests to Russian Post.
    internal static readonly string[] Active = ["tracking", "accepted", "transit", "ready", "failedAttempt", "returning"];

    // A paused revision retains the carrier status, outside the worker's active set.
    // The longest code, p:failedAttempt, fits the existing 16-character status column.
    private const string PausePrefix = "p:";
    internal static string PausedCode(string status) => PausePrefix + status;
    internal static bool IsPaused(string status) => status.StartsWith(PausePrefix, StringComparison.Ordinal);
    internal static string DisplayStatus(string status) => IsPaused(status) ? status[PausePrefix.Length..] : status;

    internal static bool IsTracked(string? status)
        => status is "delivered" or "returned" || status != null && Active.Contains(status);

    internal static bool IsCarrierStatus(string? status)
        => status != "tracking" && IsTracked(status);

    internal static bool IsTrackingNumber(string? value)
        => value is { Length: 13 or 14 } &&
            Regex.IsMatch(value, @"\A(?:[0-9]{14}|[A-Z]{2}[0-9]{9}[A-Z]{2})\z");
}
