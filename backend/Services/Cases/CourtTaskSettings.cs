using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Services.Cases;

public sealed record CourtTaskSettings
{
    internal const string Key = "cases.courtTaskSettings";
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web);

    [JsonRequired] public string Version { get; init; } = "";
    [JsonRequired] public bool PreparationEnabled { get; init; } = true;
    [JsonRequired] public int PreparationDays { get; init; } = 3;
    [JsonRequired] public bool AttendanceEnabled { get; init; } = true;
    // Older stored policies predate the naming option.
    public bool CompactHearingTitles { get; init; } = true;
    [JsonRequired] public bool DeadlinesEnabled { get; init; } = true;
    [JsonRequired] public bool AppealsEnabled { get; init; } = true;
    [JsonRequired] public int AppealFollowupDays { get; init; } = 10;
    [JsonRequired] public bool WritsEnabled { get; init; } = true;
    [JsonRequired] public int WritObtainDays { get; init; } = 7;
    [JsonRequired] public int WritSubmitDays { get; init; } = 5;
    [JsonRequired] public bool OtherEnabled { get; init; } = true;
    [JsonRequired] public bool ShowHearingWizard { get; init; } = true;
    [JsonRequired] public bool SuggestHigherCourt { get; init; } = true;
    [JsonRequired] public bool SyncLinkedInstances { get; init; }
    [JsonRequired] public bool ProtectScheduledHearings { get; init; } = true;

    internal bool ValidIntervals => PreparationDays is >= 1 and <= 90 && AppealFollowupDays is >= 1 and <= 90
        && WritObtainDays is >= 1 and <= 90 && WritSubmitDays is >= 1 and <= 90;

    internal string Serialize() => JsonSerializer.Serialize(this, Options);

    internal static async Task<CourtTaskSettings> LoadAsync(PaymentContext db, CancellationToken ct)
    {
        var raw = await db.SystemSettings.AsNoTracking().Where(row => row.Key == Key)
            .Select(row => row.Value).SingleOrDefaultAsync(ct);
        if (raw is null) return new();
        try
        {
            if (JsonSerializer.Deserialize<CourtTaskSettings>(raw, Options) is { ValidIntervals: true, Version: not null } settings)
                return settings;
        }
        catch (JsonException) { }

        // Do not turn automation on if a saved policy cannot be read.
        return new CourtTaskSettings
        {
            PreparationEnabled = false,
            AttendanceEnabled = false,
            DeadlinesEnabled = false,
            AppealsEnabled = false,
            WritsEnabled = false,
            OtherEnabled = false,
            ShowHearingWizard = false,
            SuggestHigherCourt = false,
        };
    }
}
