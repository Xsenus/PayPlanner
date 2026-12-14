using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace PayPlanner.Api.Models;

// Browser identifier is a digest of a random HttpOnly cookie. No cookie or token is persisted.
[Index(nameof(DeviceId), nameof(LastSeenAt))]
public sealed class SecurityDevice
{
    [MaxLength(64)] public string DeviceId { get; set; } = "";
    public int UserId { get; set; }
    [MaxLength(80)] public string Name { get; set; } = "";
    public bool Trusted { get; set; }
    public bool Blocked { get; set; }
    public DateTime FirstSeenAt { get; set; }
    public DateTime LastSeenAt { get; set; }
    [MaxLength(64)] public string? Ip { get; set; }
    [MaxLength(100)] public string Browser { get; set; } = "";
}

[Index(nameof(UserId), nameof(EndedAt), nameof(ExpiresAt))]
[Index(nameof(DeviceId), nameof(StartedAt))]
[Index(nameof(ExpiresAt))]
public sealed class SecuritySession
{
    [Key, MaxLength(32)] public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public int UserId { get; set; }
    public int TokenVersion { get; set; }
    [MaxLength(64)] public string DeviceId { get; set; } = "";
    [MaxLength(64)] public string? Ip { get; set; }
    [MaxLength(100)] public string Browser { get; set; } = "";
    [MaxLength(32)] public string Method { get; set; } = "";
    public bool FreshLogin { get; set; }
    public DateTime StartedAt { get; set; }
    public DateTime LastSeenAt { get; set; }
    public DateTime ExpiresAt { get; set; }
    public DateTime? LockedAt { get; set; }
    public DateTime? PinUntil { get; set; }
    public DateTime? EndedAt { get; set; }
    [MaxLength(40)] public string? Reason { get; set; }
}

[Index(nameof(UserId), nameof(At))]
[Index(nameof(DeviceId), nameof(At))]
[Index(nameof(SessionId), nameof(At))]
[Index(nameof(Alert), nameof(ReviewedAt), nameof(At))]
[Index(nameof(At))]
[Index(nameof(Kind), nameof(At))]
public sealed class SecurityEvent
{
    public long Id { get; set; }
    public DateTime At { get; set; }
    public int? UserId { get; set; }
    [MaxLength(32)] public string Kind { get; set; } = "";
    [MaxLength(64)] public string? DeviceId { get; set; }
    [MaxLength(32)] public string? SessionId { get; set; }
    [MaxLength(64)] public string? Ip { get; set; }
    [MaxLength(100)] public string? Browser { get; set; }
    [MaxLength(400)] public string? Detail { get; set; }
    public bool Alert { get; set; }
    public DateTime? ReviewedAt { get; set; }
    public int? ReviewerId { get; set; }
    [MaxLength(400)] public string? Comment { get; set; }
    public bool Muted { get; set; }
}

public sealed class SecurityPreference
{
    [Key, DatabaseGenerated(DatabaseGeneratedOption.None)] public int UserId { get; set; }
    public int IdleMinutes { get; set; }
    public bool RestrictHours { get; set; }
    public int AccessStart { get; set; } = 8;
    public int AccessEnd { get; set; } = 18;
    [System.Text.Json.Serialization.JsonIgnore, MaxLength(512)]
    public string? PinHash { get; set; }
    public int PinFailures { get; set; }
    public DateTime? PinBlockedUntil { get; set; }
    public bool DailyReauth { get; set; }
    public bool NotifyNewDevice { get; set; } = true;
    public bool NotifySwitch { get; set; } = true;
    public bool TrustedOnly { get; set; }
    public bool SingleSession { get; set; }
    public bool EnforcedTrustedOnly { get; set; }
    public bool EnforcedSingleSession { get; set; }
    public bool EnforcedTotp { get; set; }
    public bool RequireSession { get; set; }
}

public sealed class SecurityPolicy
{
    [Key, DatabaseGenerated(DatabaseGeneratedOption.None)] public int Id { get; set; } = 1;
    public int RetentionDays { get; set; } = 180;
    public int WorkStart { get; set; } = 8;
    public int WorkEnd { get; set; } = 20;
    public bool AlertAdmins { get; set; }
}

[Index(nameof(ExpiresAt))]
public sealed class SecurityChallenge
{
    [Key, MaxLength(64)] public string Digest { get; set; } = "";
    public int UserId { get; set; }
    public int TokenVersion { get; set; }
    [MaxLength(64)] public string DeviceId { get; set; } = "";
    [MaxLength(32)] public string Method { get; set; } = "";
    public DateTime ExpiresAt { get; set; }
}
