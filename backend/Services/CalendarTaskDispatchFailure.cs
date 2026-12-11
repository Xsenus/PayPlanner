using System.Net;

namespace PayPlanner.Api.Services;

public enum CalendarTaskDispatchFailureKind
{
    Permanent,
    Temporary,
    UnknownOutcome,
}

public sealed record CalendarTaskDispatchFailure(string Provider, CalendarTaskDispatchFailureKind Kind)
{
    internal static CalendarTaskDispatchFailureKind Classify(Exception error) => error switch
    {
        CalendarCreateOutcomeUnknownException => CalendarTaskDispatchFailureKind.UnknownOutcome,
        CalendarProviderHttpException http => http.IsRetryable || IsTemporary(http.StatusCode)
            ? CalendarTaskDispatchFailureKind.Temporary : CalendarTaskDispatchFailureKind.Permanent,
        HttpRequestException http when http.StatusCode.HasValue => IsTemporary(http.StatusCode.Value)
            ? CalendarTaskDispatchFailureKind.Temporary : CalendarTaskDispatchFailureKind.Permanent,
        HttpRequestException or TimeoutException => CalendarTaskDispatchFailureKind.Temporary,
        { InnerException: { } inner } => Classify(inner),
        _ => CalendarTaskDispatchFailureKind.Permanent,
    };

    internal static bool IsTemporary(HttpStatusCode code) =>
        code is HttpStatusCode.RequestTimeout or HttpStatusCode.TooManyRequests || (int)code is >= 500 and < 600;
}

internal sealed class CalendarProviderHttpException(HttpStatusCode statusCode, string message, bool isRetryable = false)
    : InvalidOperationException(message)
{
    internal HttpStatusCode StatusCode { get; } = statusCode;
    internal bool IsRetryable { get; } = isRetryable;
}

internal sealed class CalendarCreateOutcomeUnknownException()
    : InvalidOperationException("Исход создания события пока не подтверждён внешним календарём.")
{
}

internal readonly record struct CalendarCreateReservation(int CalendarId, string EventId, bool MayCreate)
{
    // This marker is persisted before I/O, independently of queue or process lifetime.
    private const string Prefix = "calendar-create-reserved:";

    public static CalendarCreateReservation? Parse(string? value)
    {
        if (value is null || !value.StartsWith(Prefix, StringComparison.Ordinal)) return null;
        var parts = value[Prefix.Length..].Split(':');
        if (parts.Length != 3 || !int.TryParse(parts[0], out var calendarId)
            || parts[1] is not ("safe" or "check") || string.IsNullOrWhiteSpace(parts[2])) return null;
        return new CalendarCreateReservation(calendarId, parts[2], parts[1] == "safe");
    }

    public override string ToString() => $"{Prefix}{CalendarId}:{(MayCreate ? "safe" : "check")}:{EventId}";
}
